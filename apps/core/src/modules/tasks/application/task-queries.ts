import {
  taskPriorities,
  type ProjectPermission,
  type StatusCategory,
  type Task,
  type TaskDetail,
  type TaskQuery,
} from '@saas/contracts';
import { sql, type Expression, type SqlBool } from 'kysely';
import { jsonArrayFrom } from 'kysely/helpers/postgres';

import type { TenantTx } from '../../../platform/database/core-db.js';
import { keepPlan } from '../../../platform/database/prepared.js';
import { AppError } from '../../../platform/errors/app-error.js';
import type { OrgAccess } from '../../../platform/http/access.js';
import { readVisibleProjectIds, requireInProjectOf } from '../../access/index.js';

export interface TaskPlace {
  id: string;
  projectId: string;
}

/** The check for anything about one task. What someone may do is decided by the project it is in. */
export async function requireInTask(
  tx: TenantTx,
  access: OrgAccess,
  taskId: string,
  permission: ProjectPermission,
): Promise<TaskPlace> {
  const project = sql<string>`(select k.project_id from core.tasks k
    where k.org_id = ${access.orgId} and k.id = ${taskId} and k.deleted_at is null)`;
  const { projectId } = await requireInProjectOf(tx, access, project, permission);
  return { id: taskId, projectId };
}

/** A date without a time, as text. The driver would turn it into a moment, which can be another day elsewhere. */
export const dateText = (column: string) => sql<string | null>`${sql.ref(column)}::text`;

export const idArray = (ids: readonly string[]) => sql<string>`any(${ids}::uuid[])`;

/** With "any" the database cannot read one project in index order, and would sort all of its tasks each time. */
export const oneOf = (ids: readonly string[]) => (ids.length === 1 ? (ids[0] ?? '') : idArray(ids));

/**
 * Everything a list shows about these tasks. `picked` is a query with one column, their `id`. It must find only tasks in
 * projects that the caller can see: nothing here checks it.
 *
 * OFFSET 0 makes PostgreSQL look them up one by one. If it may choose, it can prefer to read all tasks of the
 * organization once, which is right for an average one and takes 300 ms in one with a million tasks.
 */
export const selectTasks = (
  tx: TenantTx,
  orgId: string,
  picked: Expression<unknown>,
  visible: readonly string[],
) =>
  tx
    .selectFrom(sql<{ id: string }>`(${picked})`.as<'k'>(sql`k(id)`))
    .innerJoinLateral(
      (eb) =>
        eb
          .selectFrom('tasks')
          .selectAll()
          .where('org_id', '=', orgId)
          .whereRef('id', '=', 'k.id')
          .where('deleted_at', 'is', null)
          .offset(sql<number>`0`)
          .as('t'),
      (join) => join.onTrue(),
    )
    .innerJoin('projects as p', (join) =>
      join.onRef('p.org_id', '=', 't.org_id').onRef('p.id', '=', 't.project_id'),
    )
    .innerJoin('workflow_statuses as s', (join) =>
      join.onRef('s.org_id', '=', 't.org_id').onRef('s.id', '=', 't.status_id'),
    )
    .leftJoin('identity.users as a', 'a.id', 't.assignee_user_id')
    .select((eb) => [
      't.id',
      't.project_id',
      't.number',
      'p.key as project_key',
      't.parent_id',
      't.title',
      't.status_id',
      's.name as status_name',
      's.category',
      't.priority',
      't.assignee_user_id',
      'a.display_name as assignee_name',
      't.milestone_id',
      't.estimate',
      dateText('t.start_date').as('start_date'),
      dateText('t.due_date').as('due_date'),
      't.completed_at',
      't.created_at',
      't.updated_at',
      't.version',
      eb
        .selectFrom('task_labels as l')
        .select(sql<string[]>`coalesce(array_agg(l.label_id::text order by l.label_id), '{}')`.as('ids'))
        .whereRef('l.org_id', '=', 't.org_id')
        .whereRef('l.task_id', '=', 't.id')
        .as('label_ids'),
      eb
        .selectFrom('tasks as c')
        .select(
          sql<number[]>`array[count(*), count(*) filter (where c.completed_at is not null)]::int[]`.as('n'),
        )
        .whereRef('c.org_id', '=', 't.org_id')
        .whereRef('c.project_id', '=', 't.project_id')
        .whereRef('c.parent_id', '=', 't.id')
        .where('c.deleted_at', 'is', null)
        .as('subtasks'),
      eb
        .selectFrom('task_dependencies as d')
        .innerJoin('tasks as b', (join) =>
          join.onRef('b.org_id', '=', 'd.org_id').onRef('b.id', '=', 'd.blocker_task_id'),
        )
        .select(sql<number>`count(*)::int`.as('n'))
        .whereRef('d.org_id', '=', 't.org_id')
        .whereRef('d.blocked_task_id', '=', 't.id')
        .where('b.completed_at', 'is', null)
        .where('b.deleted_at', 'is', null)
        .where('b.project_id', '=', idArray(visible))
        .as('open_blockers'),
    ]);

type TaskRow = Awaited<ReturnType<ReturnType<typeof selectTasks>['executeTakeFirstOrThrow']>>;

export const toTask = (row: TaskRow): Task => ({
  id: row.id,
  projectId: row.project_id,
  key: `${row.project_key}-${row.number}`,
  parentId: row.parent_id,
  title: row.title,
  status: { id: row.status_id, name: row.status_name, category: row.category as StatusCategory },
  priority: taskPriorities[row.priority] ?? 'none',
  assignee: row.assignee_user_id
    ? { userId: row.assignee_user_id, displayName: row.assignee_name ?? '' }
    : null,
  milestoneId: row.milestone_id,
  labelIds: row.label_ids ?? [],
  estimate: row.estimate === null ? null : Number(row.estimate),
  startDate: row.start_date,
  dueDate: row.due_date,
  completedAt: row.completed_at?.toISOString() ?? null,
  subtasks: { total: row.subtasks?.[0] ?? 0, closed: row.subtasks?.[1] ?? 0 },
  openBlockers: row.open_blockers ?? 0,
  createdAt: row.created_at.toISOString(),
  updatedAt: row.updated_at.toISOString(),
  version: row.version,
});

/** Call after requireInTask. */
export async function readTask(tx: TenantTx, access: OrgAccess, place: TaskPlace): Promise<TaskDetail> {
  const visible = await readVisibleProjectIds(tx, access);
  const linked = (from: 'blocker_task_id' | 'blocked_task_id', to: 'blocker_task_id' | 'blocked_task_id') =>
    jsonArrayFrom(
      tx
        .selectFrom('task_dependencies as d')
        .innerJoin('tasks as o', (join) =>
          join.onRef('o.org_id', '=', 'd.org_id').onRef('o.id', '=', `d.${to}`),
        )
        .innerJoin('projects as op', (join) =>
          join.onRef('op.org_id', '=', 'o.org_id').onRef('op.id', '=', 'o.project_id'),
        )
        .select([
          'o.id',
          sql<string>`op.key || '-' || o.number`.as('key'),
          'o.title',
          sql<boolean>`o.completed_at is not null`.as('closed'),
        ])
        .where('d.org_id', '=', access.orgId)
        .where(`d.${from}`, '=', place.id)
        .where('o.deleted_at', 'is', null)
        .where('o.project_id', '=', idArray(visible))
        .orderBy('o.id'),
    );
  const row = await selectTasks(tx, access.orgId, sql`select ${place.id}::uuid`, visible)
    .modifyFront(keepPlan)
    .innerJoin('identity.users as c', 'c.id', 't.created_by')
    .select((eb) => [
      't.description',
      't.created_by',
      'c.display_name as created_by_name',
      linked('blocked_task_id', 'blocker_task_id').as('blocked_by'),
      linked('blocker_task_id', 'blocked_task_id').as('blocks'),
      eb
        .exists(
          eb
            .selectFrom('task_watchers as w')
            .select('w.user_id')
            .whereRef('w.org_id', '=', 't.org_id')
            .whereRef('w.task_id', '=', 't.id')
            .where('w.user_id', '=', access.userId),
        )
        .as('watching'),
    ])
    .executeTakeFirst();
  if (!row) throw new AppError('not_found');
  return {
    ...toTask(row),
    description: row.description,
    createdBy: { userId: row.created_by, displayName: row.created_by_name },
    blockedBy: row.blocked_by,
    blocks: row.blocks,
    watching: Boolean(row.watching),
  };
}

export async function watch(
  tx: TenantTx,
  orgId: string,
  taskId: string,
  userIds: readonly string[],
): Promise<void> {
  if (userIds.length === 0) return;
  await tx
    .insertInto('task_watchers')
    .values([...new Set(userIds)].map((userId) => ({ org_id: orgId, task_id: taskId, user_id: userId })))
    .onConflict((conflict) => conflict.doNothing())
    .execute();
}

/** Everything that lists and boards can be narrowed down by. */
export type TaskFilter = Partial<Omit<TaskQuery, 'cursor' | 'limit' | 'q' | 'projectId'>>;

/** For a query over tasks as `t`. */
export function filterTasks({ userId }: OrgAccess, query: TaskFilter) {
  const conditions = [sql<SqlBool>`true`];
  const add = (condition: ReturnType<typeof sql<SqlBool>>) => conditions.push(condition);
  const { statusId, category, closed, assignee, createdBy, priority } = query;
  const { labelId, milestoneId, parentId, dueFrom, dueTo, sort } = query;
  if (statusId) add(sql`t.status_id = ${statusId}`);
  if (category) {
    add(sql`exists (select 1 from core.workflow_statuses c
      where c.org_id = t.org_id and c.id = t.status_id and c.category = ${category})`);
  }
  if (closed !== undefined) add(closed ? sql`t.completed_at is not null` : sql`t.completed_at is null`);
  if (assignee === 'none') add(sql`t.assignee_user_id is null`);
  else if (assignee) add(sql`t.assignee_user_id = ${assignee === 'me' ? userId : assignee}`);
  if (createdBy) add(sql`t.created_by = ${createdBy === 'me' ? userId : createdBy}`);
  if (priority) add(sql`t.priority = ${taskPriorities.indexOf(priority)}`);
  if (labelId) {
    add(sql`exists (select 1 from core.task_labels l
      where l.org_id = t.org_id and l.task_id = t.id and l.label_id = ${labelId})`);
  }
  if (milestoneId === 'none') add(sql`t.milestone_id is null`);
  else if (milestoneId) add(sql`t.milestone_id = ${milestoneId}`);
  if (parentId === 'none') add(sql`t.parent_id is null`);
  else if (parentId) add(sql`t.parent_id = ${parentId}`);
  if (dueFrom) add(sql`t.due_date >= ${dueFrom}::date`);
  if (dueTo) add(sql`t.due_date <= ${dueTo}::date`);
  if (sort === 'dueDate') add(sql`t.due_date is not null`);
  return sql<SqlBool>`(${sql.join(conditions, sql` and `)})`;
}
