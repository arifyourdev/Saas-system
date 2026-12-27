import type { Person, Project, ProjectDetail } from '@saas/contracts';
import { sql } from 'kysely';

import type { TenantTx } from '../../../platform/database/core-db.js';
import { AppError } from '../../../platform/errors/app-error.js';
import type { OrgAccess } from '../../../platform/http/access.js';
import { requireInProject } from '../../access/index.js';

/** A date without a time, as text. The driver would turn it into a moment, which can be another day elsewhere. */
export const dateText = (column: string) => sql<string | null>`${sql.ref(column)}::text`;

/** Open and closed tasks among those that match. */
export const taskCounts = (tx: TenantTx) =>
  tx
    .selectFrom('tasks as t')
    .select(
      sql<number[]>`array[count(*) filter (where t.completed_at is null), count(t.completed_at)]::int[]`.as(
        'n',
      ),
    )
    .where('t.deleted_at', 'is', null);

export const selectProjects = (tx: TenantTx, orgId: string) =>
  tx
    .selectFrom('projects as p')
    .leftJoin('identity.users as l', 'l.id', 'p.lead_user_id')
    .select([
      'p.id',
      'p.key',
      'p.name',
      'p.status',
      'p.visibility',
      'p.lead_user_id',
      'l.display_name as lead_name',
      dateText('p.start_date').as('start_date'),
      dateText('p.due_date').as('due_date'),
      'p.archived_at',
      'p.created_at',
      'p.version',
    ])
    .where('p.org_id', '=', orgId)
    .where('p.deleted_at', 'is', null);

type ProjectRow = Awaited<ReturnType<ReturnType<typeof selectProjects>['executeTakeFirstOrThrow']>>;

export const toProject = (row: ProjectRow): Project => ({
  id: row.id,
  key: row.key,
  name: row.name,
  status: row.status as Project['status'],
  visibility: row.visibility as Project['visibility'],
  lead: row.lead_user_id
    ? ({ userId: row.lead_user_id, displayName: row.lead_name ?? '' } satisfies Person)
    : null,
  startDate: row.start_date,
  dueDate: row.due_date,
  archivedAt: row.archived_at?.toISOString() ?? null,
  createdAt: row.created_at.toISOString(),
  version: row.version,
});

/** Includes the check that they may see it. */
export async function readProject(
  tx: TenantTx,
  access: OrgAccess,
  projectId: string,
): Promise<ProjectDetail> {
  const permissions = await requireInProject(tx, access, projectId, 'project.read');
  const row = await selectProjects(tx, access.orgId)
    .select([
      'p.description',
      taskCounts(tx)
        .whereRef('t.org_id', '=', sql.ref('p.org_id'))
        .whereRef('t.project_id', '=', sql.ref('p.id'))
        .as('tasks'),
    ])
    .where('p.id', '=', projectId)
    .executeTakeFirst();
  if (!row) throw new AppError('not_found');
  return {
    ...toProject(row),
    description: row.description,
    tasks: { open: row.tasks?.[0] ?? 0, closed: row.tasks?.[1] ?? 0 },
    permissions: [...permissions].sort(),
  };
}
