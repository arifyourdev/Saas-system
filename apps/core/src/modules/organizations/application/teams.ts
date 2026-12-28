import { Injectable } from '@nestjs/common';
import type { PageQuery, Team, TeamMember, TeamQuery } from '@saas/contracts';
import { sql } from 'kysely';

import { CoreDb, type TenantTx } from '../../../platform/database/core-db.js';
import { AppError } from '../../../platform/errors/app-error.js';
import type { OrgAccess } from '../../../platform/http/access.js';
import { containing, readPage } from '../../../platform/http/page.js';
import { AccessChanges, readTeamPermissions, requireHeld } from '../../access/index.js';
import { recordAudit, type AuditRecord } from '../../audit/index.js';

/**
 * Teams can be given a role in projects. So joining one can open private projects, and changing who is in it
 * follows the same rule as handing out a role: nobody can give or take what they do not have.
 */
@Injectable()
export class Teams {
  constructor(
    private readonly db: CoreDb,
    private readonly changes: AccessChanges,
  ) {}

  async list(access: OrgAccess, { q, userId, ...page }: TeamQuery) {
    const { rows, nextCursor } = await this.db.tenant(access, (tx) => {
      let query = selectTeams(tx, access.orgId);
      if (q) query = query.where('t.name', 'ilike', containing(q));
      if (userId) {
        query = query.where((eb) =>
          eb.exists(
            eb
              .selectFrom('team_members as mine')
              .select('mine.user_id')
              .whereRef('mine.org_id', '=', 't.org_id')
              .whereRef('mine.team_id', '=', 't.id')
              .where('mine.user_id', '=', userId),
          ),
        );
      }
      return readPage(query, page, { by: sql`lower(t.name)`, type: 'text', id: sql`t.id` });
    });
    return { data: rows.map(toTeam), nextCursor };
  }

  async read(access: OrgAccess, teamId: string): Promise<Team> {
    return await this.db.tenant(access, (tx) => readTeam(tx, access.orgId, teamId));
  }

  async create(access: OrgAccess, input: { name: string; description: string }): Promise<Team> {
    return await this.db.tenant(access, async (tx) => {
      const { id } = await tx
        .insertInto('teams')
        .values({ org_id: access.orgId, ...input })
        .returning('id')
        .executeTakeFirstOrThrow();
      await audit(tx, access, 'team.created', id, { name: input.name });
      return await readTeam(tx, access.orgId, id);
    });
  }

  async update(
    access: OrgAccess,
    teamId: string,
    version: number,
    input: { name?: string | undefined; description?: string | undefined },
  ): Promise<Team> {
    return await this.db.tenant(access, async (tx) => {
      const before = await readTeam(tx, access.orgId, teamId);
      const updated = await tx
        .updateTable('teams')
        .set({ name: input.name ?? before.name, description: input.description ?? before.description })
        .where('org_id', '=', access.orgId)
        .where('id', '=', teamId)
        .where('version', '=', version)
        .executeTakeFirst();
      if (updated.numUpdatedRows === 0n) throw new AppError('version_conflict');
      const after = await readTeam(tx, access.orgId, teamId);
      await audit(tx, access, 'team.updated', teamId, { name: [before.name, after.name] });
      return after;
    });
  }

  /** Its members lose the project access they had only through this team. */
  async remove(access: OrgAccess, teamId: string): Promise<void> {
    await this.changes.run(access, 'team.manage', async (tx, actor) => {
      const team = await readTeam(tx, access.orgId, teamId);
      requireHeld(actor, await readTeamPermissions(tx, access.orgId, teamId));
      await tx.deleteFrom('teams').where('org_id', '=', access.orgId).where('id', '=', teamId).execute();
      await audit(tx, access, 'team.deleted', teamId, { name: team.name, members: team.memberCount });
    });
  }

  async listMembers(access: OrgAccess, teamId: string, page: PageQuery) {
    const { rows, nextCursor } = await this.db.tenant(access, async (tx) => {
      await readTeam(tx, access.orgId, teamId);
      return await readPage(selectTeamMembers(tx, access.orgId, teamId), page, {
        by: sql`lower(u.display_name)`,
        type: 'text',
        id: sql`t.user_id`,
      });
    });
    return { data: rows.map(toTeamMember), nextCursor };
  }

  /** Adds someone, or changes whether they lead. Sending it twice changes nothing more. */
  async setMember(access: OrgAccess, teamId: string, userId: string, isLead: boolean): Promise<TeamMember> {
    const { orgId } = access;
    return await this.changes.run(access, 'team.manage', async (tx, actor) => {
      await readTeam(tx, orgId, teamId);
      requireHeld(actor, await readTeamPermissions(tx, orgId, teamId));
      const member = await tx
        .selectFrom('organization_members')
        .select('user_id')
        .where('org_id', '=', orgId)
        .where('user_id', '=', userId)
        .where('status', '=', 'active')
        .executeTakeFirst();
      if (!member) throw new AppError('not_found', 'Not an active member of this organization');
      const one = selectTeamMembers(tx, orgId, teamId).where('t.user_id', '=', userId);
      const before = await one.executeTakeFirst();
      if (before?.is_lead === isLead) return toTeamMember(before);
      await tx
        .insertInto('team_members')
        .values({ org_id: orgId, team_id: teamId, user_id: userId, is_lead: isLead })
        .onConflict((conflict) =>
          conflict.columns(['org_id', 'team_id', 'user_id']).doUpdateSet({ is_lead: isLead }),
        )
        .execute();
      const action = before ? 'team.member_changed' : 'team.member_added';
      await audit(tx, access, action, teamId, { userId, isLead });
      return toTeamMember(await one.executeTakeFirstOrThrow());
    });
  }

  async removeMember(access: OrgAccess, teamId: string, userId: string): Promise<void> {
    const { orgId } = access;
    await this.changes.run(access, 'team.manage', async (tx, actor) => {
      await readTeam(tx, orgId, teamId);
      requireHeld(actor, await readTeamPermissions(tx, orgId, teamId));
      const removed = await tx
        .deleteFrom('team_members')
        .where('org_id', '=', orgId)
        .where('team_id', '=', teamId)
        .where('user_id', '=', userId)
        .executeTakeFirst();
      if (removed.numDeletedRows === 0n) throw new AppError('not_found');
      await audit(tx, access, 'team.member_removed', teamId, { userId });
    });
  }
}

const audit = (
  tx: TenantTx,
  { orgId, userId }: OrgAccess,
  action: string,
  teamId: string,
  metadata: NonNullable<AuditRecord['metadata']>,
) => recordAudit(tx, { orgId, actorUserId: userId, action, targetType: 'team', targetId: teamId, metadata });

const selectTeams = (tx: TenantTx, orgId: string) =>
  tx
    .selectFrom('teams as t')
    .select((eb) => [
      't.id',
      't.name',
      't.description',
      't.version',
      eb
        .selectFrom('team_members as m')
        .select((count) => count.fn.countAll().as('n'))
        .whereRef('m.org_id', '=', 't.org_id')
        .whereRef('m.team_id', '=', 't.id')
        .as('member_count'),
    ])
    .where('t.org_id', '=', orgId);

async function readTeam(tx: TenantTx, orgId: string, teamId: string): Promise<Team> {
  const row = await selectTeams(tx, orgId).where('t.id', '=', teamId).executeTakeFirst();
  if (!row) throw new AppError('not_found');
  return toTeam(row);
}

type TeamRow = Awaited<ReturnType<ReturnType<typeof selectTeams>['executeTakeFirstOrThrow']>>;
const toTeam = (row: TeamRow): Team => ({
  id: row.id,
  name: row.name,
  description: row.description,
  memberCount: Number(row.member_count),
  version: row.version,
});

const selectTeamMembers = (tx: TenantTx, orgId: string, teamId: string) =>
  tx
    .selectFrom('team_members as t')
    .innerJoin('identity.users as u', 'u.id', 't.user_id')
    .innerJoin('organization_members as m', (join) =>
      join.onRef('m.org_id', '=', 't.org_id').onRef('m.user_id', '=', 't.user_id'),
    )
    .select(['t.user_id', 'u.display_name', 'm.status', 't.is_lead'])
    .where('t.org_id', '=', orgId)
    .where('t.team_id', '=', teamId);

type TeamMemberRow = Awaited<ReturnType<ReturnType<typeof selectTeamMembers>['executeTakeFirstOrThrow']>>;
const toTeamMember = (row: TeamMemberRow): TeamMember => ({
  userId: row.user_id,
  displayName: row.display_name,
  status: row.status as TeamMember['status'],
  isLead: row.is_lead,
});
