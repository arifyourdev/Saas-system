import { Injectable } from '@nestjs/common';
import type { Permission, Role } from '@saas/contracts';
import { sql } from 'kysely';

import { CoreDb, type TenantTx } from '../../../platform/database/core-db.js';
import { AppError } from '../../../platform/errors/app-error.js';
import { appendEvent } from '../../../platform/events/event.js';
import type { OrgAccess } from '../../../platform/http/access.js';
import { recordAudit } from '../../audit/index.js';
import { AccessChanges, isProjectPermission, readAssignableRole, requireHeld } from './access-changes.js';
import { readRole, readRoles } from './role-queries.js';

interface RoleInput {
  scope: 'org' | 'project';
  name: string;
  description: string;
  permissions: Permission[];
}

@Injectable()
export class Roles {
  constructor(
    private readonly db: CoreDb,
    private readonly changes: AccessChanges,
  ) {}

  async list(access: OrgAccess): Promise<Role[]> {
    return await this.db.tenant(access, (tx) => readRoles(tx, access.orgId));
  }

  async create(access: OrgAccess, input: RoleInput): Promise<Role> {
    return await this.changes.run(access, 'role.manage', async (tx, actor) => {
      requireHeld(actor, input.permissions);
      const { scope, name, description } = input;
      const { id } = await tx
        .insertInto('roles')
        .values({ org_id: access.orgId, scope, name, description })
        .returning('id')
        .executeTakeFirstOrThrow();
      await writePermissions(tx, access.orgId, id, input.permissions);
      await this.audit(tx, access, 'role.created', id, { scope, name, permissions: input.permissions });
      return await readRole(tx, access.orgId, id);
    });
  }

  async update(
    access: OrgAccess,
    roleId: string,
    version: number,
    input: Partial<Omit<RoleInput, 'scope'>>,
  ): Promise<Role> {
    return await this.changes.run(access, 'role.manage', async (tx, actor) => {
      const before = await this.editable(tx, actor, roleId);
      const wrongScope = input.permissions?.find(
        (key) => isProjectPermission(key) !== (before.scope === 'project'),
      );
      if (wrongScope) {
        throw new AppError('validation_failed', undefined, [
          { path: 'permissions', message: `${wrongScope} does not belong in this kind of role` },
        ]);
      }
      if (input.permissions) requireHeld(actor, input.permissions);
      const updated = await tx
        .updateTable('roles')
        // Always writes, so the version moves even if only the permissions changed.
        .set({ name: input.name ?? before.name, description: input.description ?? before.description })
        .where('org_id', '=', access.orgId)
        .where('id', '=', roleId)
        .where('version', '=', version)
        .executeTakeFirst();
      if (updated.numUpdatedRows === 0n) throw new AppError('version_conflict');
      if (input.permissions) {
        await tx
          .deleteFrom('role_permissions')
          .where('org_id', '=', access.orgId)
          .where('role_id', '=', roleId)
          .execute();
        await writePermissions(tx, access.orgId, roleId, input.permissions);
      }
      const after = await readRole(tx, access.orgId, roleId);
      await this.audit(tx, access, 'role.updated', roleId, {
        before: { name: before.name, permissions: before.permissions },
        after: { name: after.name, permissions: after.permissions },
      });
      return after;
    });
  }

  async remove(access: OrgAccess, roleId: string): Promise<void> {
    await this.changes.run(access, 'role.manage', async (tx, actor) => {
      const role = await this.editable(tx, actor, roleId);
      await releaseRole(tx, access.orgId, roleId);
      try {
        await tx.deleteFrom('roles').where('org_id', '=', access.orgId).where('id', '=', roleId).execute();
      } catch (error) {
        if ((error as { code?: string }).code === '23503') {
          throw new AppError(
            'conflict',
            'This role is still in use. Give its holders another role, and revoke open invitations to it, first',
          );
        }
        throw error;
      }
      await this.audit(tx, access, 'role.deleted', roleId, { name: role.name });
    });
  }

  async assign(access: OrgAccess, userId: string, version: number, roleId: string): Promise<void> {
    await this.changes.run(access, 'member.update', async (tx, actor) => {
      await readAssignableRole(tx, actor, roleId);
      const member = await tx
        .selectFrom('organization_members')
        .select('role_id')
        .where('org_id', '=', access.orgId)
        .where('user_id', '=', userId)
        .where('status', '=', 'active')
        .executeTakeFirst();
      if (!member) throw new AppError('not_found');
      // Both directions: an admin can neither create an owner nor demote one.
      requireHeld(actor, (await readRole(tx, access.orgId, member.role_id)).permissions);
      const updated = await tx
        .updateTable('organization_members')
        .set({ role_id: roleId })
        .where('org_id', '=', access.orgId)
        .where('user_id', '=', userId)
        .where('version', '=', version)
        .executeTakeFirst();
      if (updated.numUpdatedRows === 0n) throw new AppError('version_conflict');
      await this.audit(tx, access, 'member.role_changed', userId, { from: member.role_id, to: roleId });
    });
  }

  private async editable(tx: TenantTx, actor: OrgAccess, roleId: string): Promise<Role> {
    const role = await readRole(tx, actor.orgId, roleId);
    if (role.builtIn)
      throw new AppError('rule_violated', 'Built-in roles cannot be changed. Create a new role instead');
    requireHeld(actor, role.permissions);
    return role;
  }

  private async audit(
    tx: TenantTx,
    access: OrgAccess,
    action: string,
    targetId: string,
    metadata: object,
  ): Promise<void> {
    const targetType = action.split('.')[0] ?? '';
    const details = JSON.parse(JSON.stringify(metadata)) as Record<string, never>;
    await recordAudit(tx, {
      orgId: access.orgId,
      actorUserId: access.userId,
      action,
      targetType,
      targetId,
      metadata: details,
    });
    await appendEvent(tx, {
      type: 'role.changed',
      orgId: access.orgId,
      aggregateId: targetId,
      payload: { action },
    });
  }
}

/** People who left, and invitations that ended, still name their role. That must not keep it forever. */
async function releaseRole(tx: TenantTx, orgId: string, roleId: string): Promise<void> {
  await tx
    .updateTable('organization_members')
    .set({
      role_id: sql<string>`(select id from core.roles where org_id = ${orgId} and system_key = 'viewer')`,
    })
    .where('org_id', '=', orgId)
    .where('role_id', '=', roleId)
    .where('status', '=', 'removed')
    .execute();
  await tx
    .deleteFrom('invitations')
    .where('org_id', '=', orgId)
    .where('role_id', '=', roleId)
    .where(sql<boolean>`(accepted_at is not null or revoked_at is not null or expires_at <= now())`)
    .execute();
}

async function writePermissions(
  tx: TenantTx,
  orgId: string,
  roleId: string,
  keys: Permission[],
): Promise<void> {
  const rows = [...new Set(keys)].map((permission_key) => ({
    org_id: orgId,
    role_id: roleId,
    permission_key,
  }));
  if (rows.length > 0) await tx.insertInto('role_permissions').values(rows).execute();
}
