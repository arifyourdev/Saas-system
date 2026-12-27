import { Injectable } from '@nestjs/common';
import type {
  PageQuery,
  Permission,
  ProjectMember,
  ProjectPermission,
  ProjectTeam,
  Role,
} from '@saas/contracts';
import { sql } from 'kysely';

import { CoreDb, type TenantTx } from '../../../platform/database/core-db.js';
import type { Json } from '../../../platform/database/schema.js';
import { AppError } from '../../../platform/errors/app-error.js';
import { appendEvent } from '../../../platform/events/event.js';
import type { OrgAccess } from '../../../platform/http/access.js';
import { readPage } from '../../../platform/http/page.js';
import { AccessChanges, readRole, requireInProject } from '../../access/index.js';
import { recordAudit } from '../../audit/index.js';

/**
 * Who works in a project, and as what. The rule is the same as for roles in the organization: nobody can give,
 * or take away, what they may not do in this project themselves.
 */
@Injectable()
export class ProjectMembers {
  constructor(
    private readonly db: CoreDb,
    private readonly changes: AccessChanges,
  ) {}

  async list(access: OrgAccess, projectId: string, page: PageQuery) {
    const { rows, nextCursor } = await this.db.tenant(access, async (tx) => {
      await requireInProject(tx, access, projectId, 'project.read');
      return await readPage(selectMembers(tx, access.orgId, projectId), page, {
        by: sql`lower(u.display_name)`,
        type: 'text',
        id: sql`pm.user_id`,
      });
    });
    return { data: rows.map(toMember), nextCursor };
  }

  /** Adds someone, or changes their role. */
  async set(access: OrgAccess, projectId: string, userId: string, roleId: string): Promise<ProjectMember> {
    const { orgId } = access;
    return await this.changes.run(access, 'org.read', async (tx, actor) => {
      const mine = await requireInProject(tx, actor, projectId, 'project.manage_members');
      const member = await tx
        .selectFrom('organization_members')
        .select('user_id')
        .where('org_id', '=', orgId)
        .where('user_id', '=', userId)
        .where('status', '=', 'active')
        .executeTakeFirst();
      if (!member) throw new AppError('not_found', 'Not an active member of this organization');
      const role = await readProjectRole(tx, orgId, roleId);
      requireHeldHere(mine, role.permissions);

      const one = selectMembers(tx, orgId, projectId).where('pm.user_id', '=', userId);
      const before = await one.executeTakeFirst();
      if (before?.role_id === roleId) return toMember(before);
      if (before) requireHeldHere(mine, (await readRole(tx, orgId, before.role_id)).permissions);
      await tx
        .insertInto('project_members')
        .values({ org_id: orgId, project_id: projectId, user_id: userId, role_id: roleId })
        .onConflict((conflict) =>
          conflict.columns(['org_id', 'project_id', 'user_id']).doUpdateSet({ role_id: roleId }),
        )
        .execute();
      await note(tx, access, projectId, 'project.member_set', {
        userId,
        role: [before?.role_id ?? null, roleId],
      });
      return toMember(await one.executeTakeFirstOrThrow());
    });
  }

  /** Anyone can take themselves out. */
  async remove(access: OrgAccess, projectId: string, userId: string): Promise<void> {
    const { orgId } = access;
    const leaving = userId === access.userId;
    await this.changes.run(access, 'org.read', async (tx, actor) => {
      const mine = await requireInProject(
        tx,
        actor,
        projectId,
        leaving ? 'project.read' : 'project.manage_members',
      );
      const member = await selectMembers(tx, orgId, projectId)
        .where('pm.user_id', '=', userId)
        .executeTakeFirst();
      if (!member) throw new AppError('not_found');
      if (!leaving) requireHeldHere(mine, (await readRole(tx, orgId, member.role_id)).permissions);
      await tx
        .deleteFrom('project_members')
        .where('org_id', '=', orgId)
        .where('project_id', '=', projectId)
        .where('user_id', '=', userId)
        .execute();
      await note(tx, access, projectId, 'project.member_removed', { userId, role: member.role_id });
    });
  }

  async listTeams(access: OrgAccess, projectId: string, page: PageQuery) {
    const { rows, nextCursor } = await this.db.tenant(access, async (tx) => {
      await requireInProject(tx, access, projectId, 'project.read');
      return await readPage(selectTeams(tx, access.orgId, projectId), page, {
        by: sql`lower(t.name)`,
        type: 'text',
        id: sql`pt.team_id`,
      });
    });
    return { data: rows.map(toTeam), nextCursor };
  }

  /** Gives everyone in the team this role here, including those who join it later. */
  async setTeam(access: OrgAccess, projectId: string, teamId: string, roleId: string): Promise<ProjectTeam> {
    const { orgId } = access;
    return await this.changes.run(access, 'org.read', async (tx, actor) => {
      const mine = await requireInProject(tx, actor, projectId, 'project.manage_members');
      const team = await tx
        .selectFrom('teams')
        .select('id')
        .where('org_id', '=', orgId)
        .where('id', '=', teamId)
        .executeTakeFirst();
      if (!team) throw new AppError('not_found');
      const role = await readProjectRole(tx, orgId, roleId);
      requireHeldHere(mine, role.permissions);

      const one = selectTeams(tx, orgId, projectId).where('pt.team_id', '=', teamId);
      const before = await one.executeTakeFirst();
      if (before?.role_id === roleId) return toTeam(before);
      if (before) requireHeldHere(mine, (await readRole(tx, orgId, before.role_id)).permissions);
      await tx
        .insertInto('project_teams')
        .values({ org_id: orgId, project_id: projectId, team_id: teamId, role_id: roleId })
        .onConflict((conflict) =>
          conflict.columns(['org_id', 'project_id', 'team_id']).doUpdateSet({ role_id: roleId }),
        )
        .execute();
      await note(tx, access, projectId, 'project.team_set', {
        teamId,
        role: [before?.role_id ?? null, roleId],
      });
      return toTeam(await one.executeTakeFirstOrThrow());
    });
  }

  async removeTeam(access: OrgAccess, projectId: string, teamId: string): Promise<void> {
    const { orgId } = access;
    await this.changes.run(access, 'org.read', async (tx, actor) => {
      const mine = await requireInProject(tx, actor, projectId, 'project.manage_members');
      const team = await selectTeams(tx, orgId, projectId)
        .where('pt.team_id', '=', teamId)
        .executeTakeFirst();
      if (!team) throw new AppError('not_found');
      requireHeldHere(mine, (await readRole(tx, orgId, team.role_id)).permissions);
      await tx
        .deleteFrom('project_teams')
        .where('org_id', '=', orgId)
        .where('project_id', '=', projectId)
        .where('team_id', '=', teamId)
        .execute();
      await note(tx, access, projectId, 'project.team_removed', { teamId, role: team.role_id });
    });
  }
}

async function readProjectRole(tx: TenantTx, orgId: string, roleId: string): Promise<Role> {
  const role = await readRole(tx, orgId, roleId).catch((error: unknown) => {
    if (error instanceof AppError) return null;
    throw error;
  });
  if (role?.scope !== 'project') {
    throw new AppError('invalid_reference', 'That is not a role for projects in this organization');
  }
  return role;
}

function requireHeldHere(mine: ReadonlySet<ProjectPermission>, permissions: readonly Permission[]): void {
  const missing = permissions.filter((key) => !(mine as ReadonlySet<Permission>).has(key));
  if (missing.length > 0) {
    throw new AppError('forbidden', `You do not have these permissions here yourself: ${missing.join(', ')}`);
  }
}

async function note(
  tx: TenantTx,
  { orgId, userId }: OrgAccess,
  projectId: string,
  action: string,
  details: Record<string, Json>,
): Promise<void> {
  await recordAudit(tx, {
    orgId,
    actorUserId: userId,
    action,
    targetType: 'project',
    targetId: projectId,
    metadata: details,
  });
  await appendEvent(tx, {
    type: action,
    orgId,
    aggregateId: projectId,
    payload: { ...details, actorUserId: userId },
  });
}

const selectMembers = (tx: TenantTx, orgId: string, projectId: string) =>
  tx
    .selectFrom('project_members as pm')
    .innerJoin('identity.users as u', 'u.id', 'pm.user_id')
    .innerJoin('organization_members as m', (join) =>
      join.onRef('m.org_id', '=', 'pm.org_id').onRef('m.user_id', '=', 'pm.user_id'),
    )
    .innerJoin('roles as r', (join) =>
      join.onRef('r.org_id', '=', 'pm.org_id').onRef('r.id', '=', 'pm.role_id'),
    )
    .select(['pm.user_id', 'u.display_name', 'm.status', 'pm.role_id', 'r.name as role_name'])
    .where('pm.org_id', '=', orgId)
    .where('pm.project_id', '=', projectId);

type MemberRow = Awaited<ReturnType<ReturnType<typeof selectMembers>['executeTakeFirstOrThrow']>>;
const toMember = (row: MemberRow): ProjectMember => ({
  userId: row.user_id,
  displayName: row.display_name,
  status: row.status as ProjectMember['status'],
  role: { id: row.role_id, name: row.role_name },
});

const selectTeams = (tx: TenantTx, orgId: string, projectId: string) =>
  tx
    .selectFrom('project_teams as pt')
    .innerJoin('teams as t', (join) =>
      join.onRef('t.org_id', '=', 'pt.org_id').onRef('t.id', '=', 'pt.team_id'),
    )
    .innerJoin('roles as r', (join) =>
      join.onRef('r.org_id', '=', 'pt.org_id').onRef('r.id', '=', 'pt.role_id'),
    )
    .select(['pt.team_id', 't.name', 'pt.role_id', 'r.name as role_name'])
    .where('pt.org_id', '=', orgId)
    .where('pt.project_id', '=', projectId);

type TeamRow = Awaited<ReturnType<ReturnType<typeof selectTeams>['executeTakeFirstOrThrow']>>;
const toTeam = (row: TeamRow): ProjectTeam => ({
  teamId: row.team_id,
  name: row.name,
  role: { id: row.role_id, name: row.role_name },
});
