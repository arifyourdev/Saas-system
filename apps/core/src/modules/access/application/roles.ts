import { Injectable } from '@nestjs/common';
import { projectPermissions, permissionSchema, type Permission, type Role } from '@saas/contracts';
import { sql } from 'kysely';
import { z } from 'zod';

import { CoreDb, type TenantTx } from '../../../platform/database/core-db.js';
import { AppError } from '../../../platform/errors/app-error.js';
import { isConstraint } from '../../../platform/errors/problem.js';
import { appendEvent } from '../../../platform/events/event.js';
import type { OrgAccess } from '../../../platform/http/access.js';
import { recordAudit } from '../../audit/index.js';
import { CachedOrgAccess, readOrgAccess } from './org-access.js';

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
    private readonly orgAccess: CachedOrgAccess,
  ) {}

  async list(access: OrgAccess): Promise<Role[]> {
    return await this.db.tenant(access, (tx) => readRoles(tx, access.orgId));
  }

  async create(access: OrgAccess, input: RoleInput): Promise<Role> {
    return await this.change(access, async (tx, actor) => {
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
    return await this.change(access, async (tx, actor) => {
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
    await this.change(access, async (tx, actor) => {
      const role = await this.editable(tx, actor, roleId);
      try {
        await tx.deleteFrom('roles').where('org_id', '=', access.orgId).where('id', '=', roleId).execute();
      } catch (error) {
        if ((error as { code?: string }).code === '23503') {
          throw new AppError('conflict', 'This role is still in use. Give its holders another role first');
        }
        throw error;
      }
      await this.audit(tx, access, 'role.deleted', roleId, { name: role.name });
    });
  }

  async assign(access: OrgAccess, userId: string, version: number, roleId: string): Promise<void> {
    try {
      await this.change(access, async (tx, actor) => {
        const role = await readRole(tx, access.orgId, roleId).catch(() => null);
        if (role?.scope !== 'org')
          throw new AppError('invalid_reference', 'That role does not exist in this organization');
        const member = await tx
          .selectFrom('organization_members')
          .select('role_id')
          .where('org_id', '=', access.orgId)
          .where('user_id', '=', userId)
          .where('status', '=', 'active')
          .executeTakeFirst();
        if (!member) throw new AppError('not_found');
        // Both directions: an admin can neither create an owner nor demote one.
        requireHeld(actor, role.permissions);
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
    } catch (error) {
      if (isConstraint(error, 'organization_requires_owner')) {
        throw new AppError('rule_violated', 'An organization needs at least one owner');
      }
      throw error;
    }
  }

  /**
   * Runs a change with the actor's permissions read again in the same transaction, not from the cache: someone
   * demoted a moment ago must not use that minute to promote themselves back.
   */
  private async change<T>(
    access: OrgAccess,
    work: (tx: TenantTx, actor: OrgAccess) => Promise<T>,
  ): Promise<T> {
    const { orgId, userId } = access;
    const result = await this.db.tenant({ orgId, userId }, async (tx) => {
      // Role changes in one organization take turns. Otherwise two of them could each pass a check that the
      // other one makes false.
      await sql`select pg_advisory_xact_lock(hashtextextended(${`roles:${orgId}`}, 0))`.execute(tx);
      const actor = await readOrgAccess(tx, orgId, userId);
      if (!actor) throw new AppError('not_found');
      return await work(tx, actor);
    });
    await this.orgAccess.changed(orgId);
    return result;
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

const isProjectPermission = (key: Permission): boolean =>
  (projectPermissions as readonly string[]).includes(key);

/** Nobody can hand out, or take away, a permission they do not have themselves. */
function requireHeld(actor: OrgAccess, permissions: readonly Permission[]): void {
  const holdsAllProjects = actor.permissions.has('project.manage_all');
  const missing = permissions.filter(
    (key) => !(isProjectPermission(key) ? holdsAllProjects : actor.permissions.has(key)),
  );
  if (missing.length > 0)
    throw new AppError('forbidden', `You do not have these permissions yourself: ${missing.join(', ')}`);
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

async function readRole(tx: TenantTx, orgId: string, roleId: string): Promise<Role> {
  const [role] = await readRoles(tx, orgId, roleId);
  if (!role) throw new AppError('not_found');
  return role;
}

async function readRoles(tx: TenantTx, orgId: string, only?: string): Promise<Role[]> {
  let query = tx
    .selectFrom('roles as r')
    .select((eb) => [
      'r.id',
      'r.scope',
      'r.name',
      'r.description',
      'r.system_key',
      'r.version',
      eb
        .selectFrom('role_permissions as p')
        .select(
          sql<string[]>`coalesce(array_agg(p.permission_key order by p.permission_key), '{}')`.as('keys'),
        )
        .whereRef('p.org_id', '=', 'r.org_id')
        .whereRef('p.role_id', '=', 'r.id')
        .as('permissions'),
    ])
    .where('r.org_id', '=', orgId);
  if (only) query = query.where('r.id', '=', only);
  const rows = await query.orderBy('r.scope').orderBy('r.id').execute();
  return rows.map((row) => ({
    id: row.id,
    scope: row.scope === 'org' ? 'org' : 'project',
    name: row.name,
    description: row.description,
    builtIn: row.system_key !== null,
    permissions: z.array(permissionSchema).parse(row.permissions ?? []),
    version: row.version,
  }));
}
