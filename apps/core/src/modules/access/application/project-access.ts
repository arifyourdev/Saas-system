import {
  permissionSchema,
  projectPermissions,
  type Permission,
  type ProjectPermission,
} from '@saas/contracts';
import { sql } from 'kysely';
import { z } from 'zod';

import type { TenantTx } from '../../../platform/database/core-db.js';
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
  const project = await tx
    .selectFrom('projects')
    .select('visibility')
    .where('org_id', '=', access.orgId)
    .where('id', '=', projectId)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
  if (!project) return new Set();
  if (access.permissions.has('project.manage_all')) return new Set(projectPermissions);

  const { rows } = await sql<{ permission_key: string }>`
    SELECT DISTINCT rp.permission_key
    FROM (
      SELECT pm.role_id FROM core.project_members pm
      WHERE pm.org_id = ${access.orgId} AND pm.project_id = ${projectId} AND pm.user_id = ${access.userId}
      UNION
      SELECT pt.role_id FROM core.project_teams pt
      JOIN core.team_members tm ON tm.org_id = pt.org_id AND tm.team_id = pt.team_id
      WHERE pt.org_id = ${access.orgId} AND pt.project_id = ${projectId} AND tm.user_id = ${access.userId}
    ) granted
    JOIN core.role_permissions rp ON rp.org_id = ${access.orgId} AND rp.role_id = granted.role_id`.execute(
    tx,
  );
  const permissions = new Set(
    z
      .array(permissionSchema)
      .parse(rows.map((row) => row.permission_key))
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

/** The one check for anything inside a project. Hidden projects answer 404, visible ones without the right 403. */
export async function requireInProject(
  tx: TenantTx,
  access: OrgAccess,
  projectId: string,
  permission: ProjectPermission,
): Promise<void> {
  const permissions = await readProjectPermissions(tx, access, projectId);
  if (permissions.size === 0) throw new AppError('not_found');
  if (!permissions.has(permission)) throw new AppError('forbidden');
}
