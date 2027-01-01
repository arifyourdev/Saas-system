import {
  permissionSchema,
  projectPermissions,
  type Permission,
  type ProjectPermission,
} from '@saas/contracts';
import { sql, type RawBuilder } from 'kysely';
import { z } from 'zod';

import type { TenantTx } from '../../../platform/database/core-db.js';
import { keepPlan } from '../../../platform/database/prepared.js';
import { AppError } from '../../../platform/errors/app-error.js';
import type { OrgAccess } from '../../../platform/http/access.js';

/**
 * What someone may do in one project: everything granted by their own project role, by their teams' roles and
 * by their organization role. Empty means the project should appear not to exist. Row-level security separates
 * organizations but not projects, so this function is what keeps private projects private.
 */
export async function readProjectPermissions(
  tx: TenantTx,
  access: OrgAccess,
  projectId: string,
): Promise<ReadonlySet<ProjectPermission>> {
  const project = await findProject(tx, access, sql`${projectId}::uuid`);
  return project ? permissionsIn(access, project) : new Set();
}

/** The project, with what the caller's own roles in it allow. In one query, because most requests begin with it. */
const findProject = (tx: TenantTx, access: OrgAccess, id: RawBuilder<string>) =>
  tx
    .selectFrom('projects as p')
    .modifyFront(keepPlan)
    .select([
      'p.id',
      'p.visibility',
      'p.archived_at',
      sql<string[]>`array(select distinct rp.permission_key from core.role_permissions rp
        where rp.org_id = p.org_id and rp.role_id in (${rolesIn(sql`${access.userId}`)}))`.as('granted'),
    ])
    .where('p.org_id', '=', access.orgId)
    .where('p.id', '=', id)
    .where('p.deleted_at', 'is', null)
    .executeTakeFirst();

type FoundProject = NonNullable<Awaited<ReturnType<typeof findProject>>>;

function permissionsIn(access: OrgAccess, project: FoundProject): ReadonlySet<ProjectPermission> {
  if (access.permissions.has('project.manage_all')) return new Set(projectPermissions);

  const permissions = new Set(
    z
      .array(permissionSchema)
      .parse(project.granted)
      .filter((key) => (projectPermissions as readonly string[]).includes(key)) as ProjectPermission[],
  );
  if (project.visibility === 'org' && access.permissions.has('project.read_open'))
    permissions.add('project.read');
  // A role that forgets project.read would otherwise allow edits to something its holder cannot see.
  return permissions.has('project.read') ? permissions : new Set();
}

/** What a team's members can do in projects because of the team. Whoever adds someone hands all of this out. */
export async function readTeamPermissions(
  tx: TenantTx,
  orgId: string,
  teamId: string,
): Promise<Permission[]> {
  const rows = await tx
    .selectFrom('project_teams as t')
    .innerJoin('role_permissions as p', (join) =>
      join.onRef('p.org_id', '=', 't.org_id').onRef('p.role_id', '=', 't.role_id'),
    )
    .select('p.permission_key')
    .distinct()
    .where('t.org_id', '=', orgId)
    .where('t.team_id', '=', teamId)
    .execute();
  return z.array(permissionSchema).parse(rows.map((row) => row.permission_key));
}

/** For `core.projects as p`. Agrees with readProjectPermissions, but for a whole list at once. */
export function visibleProject(access: OrgAccess): RawBuilder<boolean> {
  if (access.permissions.has('project.manage_all')) return sql<boolean>`true`;
  const open = access.permissions.has('project.read_open') ? sql`p.visibility = 'org'` : sql`false`;
  return sql<boolean>`(${open} or exists (
    select 1 from core.role_permissions rp
    where rp.org_id = p.org_id and rp.permission_key = 'project.read' and rp.role_id in (${rolesIn(sql`${access.userId}`)})))`;
}

/** For `core.projects as p`: whether they belong to it, themselves or through a team. */
export const belongsToProject = (access: OrgAccess): RawBuilder<boolean> =>
  sql<boolean>`exists (${rolesIn(sql`${access.userId}`)})`;

const rolesIn = (userId: RawBuilder<unknown>) => sql`
  select pm.role_id from core.project_members pm
  where pm.org_id = p.org_id and pm.project_id = p.id and pm.user_id = ${userId}
  union all
  select pt.role_id from core.project_teams pt
  join core.team_members tm on tm.org_id = pt.org_id and tm.team_id = pt.team_id
  where pt.org_id = p.org_id and pt.project_id = p.id and tm.user_id = ${userId}`;

export async function readVisibleProjectIds(tx: TenantTx, access: OrgAccess): Promise<string[]> {
  const rows = await tx
    .selectFrom('projects as p')
    .modifyFront(keepPlan)
    .select('p.id')
    .where('p.org_id', '=', access.orgId)
    .where('p.deleted_at', 'is', null)
    .where(visibleProject(access))
    .execute();
  return rows.map((row) => row.id);
}

export interface Reader {
  projectId: string;
  userId: string;
}

/**
 * Keeps those who can open the project they are asked about. Agrees with readProjectPermissions, but for many
 * people and projects at once.
 */
export async function onlyReaders(tx: TenantTx, orgId: string, asked: readonly Reader[]): Promise<Reader[]> {
  if (asked.length === 0) return [];
  const { rows } = await sql<Reader>`
    select p.id as "projectId", m.user_id as "userId"
    from unnest(${asked.map((one) => one.projectId)}::uuid[], ${asked.map((one) => one.userId)}::uuid[])
      as a (project_id, user_id)
    join core.projects p on p.org_id = ${orgId} and p.id = a.project_id and p.deleted_at is null
    join core.organizations o on o.id = p.org_id and o.status = 'active' and o.deleted_at is null
    join core.organization_members m on m.org_id = p.org_id and m.user_id = a.user_id and m.status = 'active'
    where exists (
      select 1 from core.role_permissions rp
      where rp.org_id = p.org_id and rp.role_id = m.role_id and (rp.permission_key = 'project.manage_all'
        or (rp.permission_key = 'project.read_open' and p.visibility = 'org'))
    ) or exists (
      select 1 from core.role_permissions rp
      where rp.org_id = p.org_id and rp.permission_key = 'project.read'
        and rp.role_id in (${rolesIn(sql`m.user_id`)}))`.execute(tx);
  return rows;
}

/** Who of these people can open the project. Asked before naming them there or giving them work in it. */
export async function whoCanOpen(
  tx: TenantTx,
  orgId: string,
  projectId: string,
  userIds: readonly string[],
): Promise<Set<string>> {
  const asked = userIds.map((userId) => ({ projectId, userId }));
  return new Set((await onlyReaders(tx, orgId, asked)).map((reader) => reader.userId));
}

export const canOpenProject = async (
  tx: TenantTx,
  orgId: string,
  userId: string,
  projectId: string,
): Promise<boolean> => (await whoCanOpen(tx, orgId, projectId, [userId])).has(userId);

/** What still works in an archived project. Everything else would change its work. */
const whileArchived: readonly ProjectPermission[] = [
  'project.read',
  'project.update',
  'project.delete',
  'project.manage_members',
  'report.read',
];

/**
 * The one check for anything inside a project. Hidden projects answer 404, visible ones without the right 403.
 * Returns everything they may do there.
 */
export async function requireInProject(
  tx: TenantTx,
  access: OrgAccess,
  projectId: string,
  permission: ProjectPermission,
): Promise<ReadonlySet<ProjectPermission>> {
  return (await requireInProjectOf(tx, access, sql`${projectId}::uuid`, permission)).permissions;
}

/** The same check for something in a project. `id` is a subquery that finds the project, or nothing. */
export async function requireInProjectOf(
  tx: TenantTx,
  access: OrgAccess,
  id: RawBuilder<string>,
  permission: ProjectPermission,
): Promise<{ projectId: string; permissions: ReadonlySet<ProjectPermission> }> {
  const project = await findProject(tx, access, id);
  const permissions = project && permissionsIn(access, project);
  if (!permissions || permissions.size === 0) throw new AppError('not_found');
  if (!permissions.has(permission)) throw new AppError('forbidden');
  if (project.archived_at && !whileArchived.includes(permission)) {
    throw new AppError('rule_violated', 'This project is archived. Restore it to make changes');
  }
  return { projectId: project.id, permissions };
}
