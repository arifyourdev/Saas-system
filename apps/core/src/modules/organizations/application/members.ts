import { Injectable } from '@nestjs/common';
import type { Member, MemberQuery } from '@saas/contracts';
import { sql } from 'kysely';

import { CoreDb, type TenantTx } from '../../../platform/database/core-db.js';
import { AppError } from '../../../platform/errors/app-error.js';
import { appendEvent } from '../../../platform/events/event.js';
import type { OrgAccess } from '../../../platform/http/access.js';
import { containing, readPage } from '../../../platform/http/page.js';
import { AccessChanges, readRole, requireHeld } from '../../access/index.js';
import { recordAudit } from '../../audit/index.js';
import { Entitlements } from '../../entitlements/index.js';

@Injectable()
export class Members {
  constructor(
    private readonly db: CoreDb,
    private readonly changes: AccessChanges,
    private readonly entitlements: Entitlements,
  ) {}

  async list(access: OrgAccess, { status, roleId, q, sort, ...page }: MemberQuery) {
    const { rows, nextCursor } = await this.db.tenant(access, (tx) => {
      let query = selectMembers(tx, access.orgId).where('m.status', '=', status);
      if (roleId) query = query.where('m.role_id', '=', roleId);
      if (q) {
        const pattern = containing(q);
        // Someone who left is found by name only, as their address is no longer shown.
        query = query.where(
          sql<boolean>`(u.display_name ilike ${pattern} or (m.status <> 'removed' and u.email ilike ${pattern}))`,
        );
      }
      return readPage(
        query,
        page,
        sort === 'name'
          ? { by: sql`lower(u.display_name)`, type: 'text', id: sql`m.user_id` }
          : { by: sql`m.joined_at`, type: 'timestamptz', descending: true, id: sql`m.user_id` },
      );
    });
    return { data: rows.map(toMember), nextCursor };
  }

  async read(access: OrgAccess, userId: string): Promise<Member> {
    return await this.db.tenant(access, (tx) => readMember(tx, access.orgId, userId));
  }

  /** Suspending closes the organization to someone and frees their seat, but keeps their teams and projects. */
  async setStatus(
    access: OrgAccess,
    userId: string,
    version: number,
    status: 'active' | 'suspended',
  ): Promise<Member> {
    if (userId === access.userId) {
      throw new AppError('rule_violated', 'You cannot change your own membership. Leave instead');
    }
    return await this.changes.run(access, 'member.update', async (tx, actor) => {
      const member = await present(tx, actor, userId);
      if (member.version !== version) throw new AppError('version_conflict');
      if (member.status === status) return member;
      if (status === 'active') await this.entitlements.requireRoom(tx, access.orgId, 'seats');
      await tx
        .updateTable('organization_members')
        .set({ status })
        .where('org_id', '=', access.orgId)
        .where('user_id', '=', userId)
        .execute();
      await note(tx, access, userId, status === 'active' ? 'member.restored' : 'member.suspended');
      return await readMember(tx, access.orgId, userId);
    });
  }

  async remove(access: OrgAccess, userId: string): Promise<void> {
    await this.changes.run(access, 'member.remove', async (tx, actor) => {
      await present(tx, actor, userId);
      await end(tx, access, userId, 'member.removed');
    });
  }

  async leave(access: OrgAccess): Promise<void> {
    await this.changes.run(access, 'org.read', (tx) => end(tx, access, access.userId, 'member.left'));
  }
}

/** A member who has not left, and whose rights the actor may touch. */
async function present(tx: TenantTx, actor: OrgAccess, userId: string): Promise<Member> {
  const member = await readMember(tx, actor.orgId, userId);
  if (member.status === 'removed') throw new AppError('not_found');
  requireHeld(actor, (await readRole(tx, actor.orgId, member.role.id)).permissions);
  return member;
}

/** The database removes their teams and projects with this, and refuses if no owner would be left. */
async function end(
  tx: TenantTx,
  access: OrgAccess,
  userId: string,
  action: 'member.removed' | 'member.left',
): Promise<void> {
  await tx
    .updateTable('organization_members')
    .set({ status: 'removed', removed_at: sql<Date>`now()` })
    .where('org_id', '=', access.orgId)
    .where('user_id', '=', userId)
    .execute();
  // Otherwise someone about to be removed could invite a second address of their own first.
  const revoked = await tx
    .updateTable('invitations')
    .set({ revoked_at: sql<Date>`now()` })
    .where('org_id', '=', access.orgId)
    .where('invited_by', '=', userId)
    .where('accepted_at', 'is', null)
    .where('revoked_at', 'is', null)
    .executeTakeFirst();
  await note(tx, access, userId, action, { invitationsRevoked: Number(revoked.numUpdatedRows) });
}

async function note(
  tx: TenantTx,
  { orgId, userId: actorUserId }: OrgAccess,
  userId: string,
  action: string,
  metadata: Record<string, number> = {},
): Promise<void> {
  await recordAudit(tx, { orgId, actorUserId, action, targetType: 'member', targetId: userId, metadata });
  // Leaving and being removed are the same to everything that reacts.
  const type = action === 'member.left' ? 'member.removed' : action;
  await appendEvent(tx, { type, orgId, aggregateId: userId, payload: {} });
}

const selectMembers = (tx: TenantTx, orgId: string) =>
  tx
    .selectFrom('organization_members as m')
    .innerJoin('identity.users as u', 'u.id', 'm.user_id')
    .innerJoin('roles as r', (join) =>
      join.onRef('r.org_id', '=', 'm.org_id').onRef('r.id', '=', 'm.role_id'),
    )
    .select([
      'm.user_id',
      'u.display_name',
      'u.email',
      'm.role_id',
      'r.name as role_name',
      'm.status',
      'm.joined_at',
      'm.version',
    ])
    .where('m.org_id', '=', orgId);

type MemberRow = Awaited<ReturnType<ReturnType<typeof selectMembers>['executeTakeFirstOrThrow']>>;

async function readMember(tx: TenantTx, orgId: string, userId: string): Promise<Member> {
  const row = await selectMembers(tx, orgId).where('m.user_id', '=', userId).executeTakeFirst();
  if (!row) throw new AppError('not_found');
  return toMember(row);
}

const toMember = (row: MemberRow): Member => ({
  userId: row.user_id,
  displayName: row.display_name,
  email: row.status === 'removed' ? null : row.email,
  role: { id: row.role_id, name: row.role_name },
  status: row.status as Member['status'],
  joinedAt: row.joined_at.toISOString(),
  version: row.version,
});
