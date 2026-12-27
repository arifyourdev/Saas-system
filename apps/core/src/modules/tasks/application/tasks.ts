import { Injectable } from '@nestjs/common';
import {
  taskPriorities,
  type CreateTask,
  type TaskDetail,
  type TaskQuery,
  type UpdateTask,
} from '@saas/contracts';
import { sql, type SqlBool } from 'kysely';

import { CoreDb, type TenantTx } from '../../../platform/database/core-db.js';
import type { Json } from '../../../platform/database/schema.js';
import { AppError } from '../../../platform/errors/app-error.js';
import { explaining } from '../../../platform/errors/problem.js';
import { appendEvent } from '../../../platform/events/event.js';
import type { OrgAccess } from '../../../platform/http/access.js';
import { readPage } from '../../../platform/http/page.js';
import { canOpenProject, readVisibleProjectIds, requireInProject } from '../../access/index.js';
import { rankBetween } from '../domain/rank.js';
import { recordActivity } from './activity.js';
import { boardOrder, isClosed, lastRank, lockBoard } from './board.js';
import { dateText, readTask, requireInTask, selectTasks, toTask, watch } from './task-queries.js';
import { readStatus, readStatuses } from './workflow-queries.js';

/** More than anyone reads. The database function stops at the same number. */
const maxMatches = 200;
const rules = {
  tasks_dates: ['rule_violated', 'The due date is before the start date'],
  tasks_parent_top_level: ['rule_violated', 'A subtask cannot have subtasks'],
  tasks_org_id_project_id_milestone_id_fkey: [
    'invalid_reference',
    'That milestone does not exist in this project',
  ],
  task_labels_org_id_label_id_fkey: ['invalid_reference', 'That label does not exist'],
} as const;

const orders = {
  // IDs are made in order of time, so this needs no index of its own.
  '-createdAt': { by: sql`t.id`, type: 'uuid', descending: true, id: sql`t.id` },
  '-updatedAt': { by: sql`t.updated_at`, type: 'timestamptz', descending: true, id: sql`t.id` },
  dueDate: { by: sql`t.due_date`, type: 'date', id: sql`t.id` },
  '-priority': { by: sql`t.priority`, type: 'int', descending: true, id: sql`t.id` },
  board: boardOrder,
} as const;

@Injectable()
export class Tasks {
  constructor(private readonly db: CoreDb) {}

  async list(access: OrgAccess, query: TaskQuery) {
    const { orgId } = access;
    return await this.db.tenant(access, async (tx) => {
      const visible = await readVisibleProjectIds(tx, access);
      const { projectId, q, cursor, limit, sort } = query;
      if (projectId && !visible.includes(projectId)) throw new AppError('not_found');
      const projectIds = projectId ? [projectId] : visible;
      let found = selectTasks(tx, orgId, projectIds, visible).where(filters(access, query));

      if (q !== undefined) {
        const ids = await search(tx, orgId, q, projectIds);
        found = found
          .where(sql<SqlBool>`t.id = any(${ids}::uuid[])`)
          .orderBy(sql`array_position(${ids}::uuid[], t.id)`);
        return { data: (await found.limit(limit).execute()).map(toTask), nextCursor: null };
      }
      const { rows, nextCursor } = await readPage(found, { cursor, limit }, orders[sort]);
      return { data: rows.map(toTask), nextCursor };
    });
  }

  async read(access: OrgAccess, taskId: string): Promise<TaskDetail> {
    return await this.db.tenant(access, async (tx) =>
      readTask(tx, access, await requireInTask(tx, access, taskId, 'project.read')),
    );
  }

  async create(access: OrgAccess, projectId: string, input: CreateTask): Promise<TaskDetail> {
    const { orgId, userId } = access;
    return await explaining(rules, () =>
      this.db.tenant(access, async (tx) => {
        const mine = await requireInProject(tx, access, projectId, 'task.create');
        if (input.assigneeUserId) {
          if (!mine.has('task.assign')) throw new AppError('forbidden');
          await requireAssignable(tx, orgId, projectId, input.assigneeUserId);
        }
        await lockBoard(tx, orgId, projectId);
        const status = input.statusId
          ? await readStatus(tx, orgId, projectId, input.statusId)
          : (await readStatuses(tx, orgId, projectId))[0];
        if (!status) throw new AppError('invalid_reference', 'That status does not exist in this project');
        if (input.parentId) await requireParent(tx, orgId, projectId, input.parentId);

        const { last_task_number: number } = await tx
          .updateTable('project_counters')
          .set((eb) => ({ last_task_number: eb('last_task_number', '+', 1) }))
          .where('org_id', '=', orgId)
          .where('project_id', '=', projectId)
          .returning('last_task_number')
          .executeTakeFirstOrThrow();
        const { id, version } = await tx
          .insertInto('tasks')
          .values({
            org_id: orgId,
            project_id: projectId,
            number,
            parent_id: input.parentId,
            title: input.title,
            description: input.description,
            status_id: status.id,
            priority: taskPriorities.indexOf(input.priority),
            milestone_id: input.milestoneId,
            assignee_user_id: input.assigneeUserId,
            rank: rankBetween(await lastRank(tx, orgId, projectId, status.id), null),
            estimate: input.estimate,
            start_date: input.startDate,
            due_date: input.dueDate,
            completed_at: isClosed(status.category) ? sql<Date>`now()` : null,
            created_by: userId,
          })
          .returning(['id', 'version'])
          .executeTakeFirstOrThrow();
        const labelIds = [...new Set(input.labelIds)];
        if (labelIds.length > 0) {
          await tx
            .insertInto('task_labels')
            .values(labelIds.map((labelId) => ({ org_id: orgId, task_id: id, label_id: labelId })))
            .execute();
        }
        await watch(tx, orgId, id, [userId, ...(input.assigneeUserId ? [input.assigneeUserId] : [])]);
        await recordActivity(tx, {
          orgId,
          projectId,
          taskId: id,
          actorUserId: userId,
          action: 'task.created',
        });
        await appendEvent(tx, {
          type: 'task.created',
          orgId,
          aggregateId: id,
          aggregateVersion: version,
          payload: { projectId, assigneeUserId: input.assigneeUserId, actorUserId: userId },
        });
        return await readTask(tx, access, { id, projectId });
      }),
    );
  }

  async update(access: OrgAccess, taskId: string, version: number, input: UpdateTask): Promise<TaskDetail> {
    const { orgId, userId } = access;
    return await explaining(rules, () =>
      this.db.tenant(access, async (tx) => {
        const { assigneeUserId, ...rest } = input;
        const assigns = assigneeUserId !== undefined;
        const edits = !assigns || Object.values(rest).some((value) => value !== undefined);
        const place = await requireInTask(tx, access, taskId, edits ? 'task.update' : 'task.assign');
        if (assigns && edits) await requireInProject(tx, access, place.projectId, 'task.assign');

        const before = await readFields(tx, orgId, taskId);
        if (before.version !== version) throw new AppError('version_conflict');
        const after = { ...before.fields, ...definedOnly(input) };
        const changes = differences(before.fields, after);
        if (Object.keys(changes).length === 0) return await readTask(tx, access, place);
        if (assigneeUserId && changes['assigneeUserId']) {
          await requireAssignable(tx, orgId, place.projectId, assigneeUserId);
          await watch(tx, orgId, taskId, [assigneeUserId]);
        }
        await tx
          .updateTable('tasks')
          .set({
            title: after.title,
            description: after.description,
            priority: taskPriorities.indexOf(after.priority),
            assignee_user_id: after.assigneeUserId,
            milestone_id: after.milestoneId,
            estimate: after.estimate,
            start_date: after.startDate,
            due_date: after.dueDate,
          })
          .where('org_id', '=', orgId)
          .where('id', '=', taskId)
          .execute();
        await recordActivity(tx, {
          orgId,
          projectId: place.projectId,
          taskId,
          actorUserId: userId,
          action: 'task.updated',
          changes,
        });
        await appendEvent(tx, {
          type: 'task.updated',
          orgId,
          aggregateId: taskId,
          aggregateVersion: version + 1,
          payload: {
            projectId: place.projectId,
            changed: Object.keys(changes),
            ...(changes['assigneeUserId'] && { assigneeUserId: after.assigneeUserId }),
            actorUserId: userId,
          },
        });
        return await readTask(tx, access, place);
      }),
    );
  }

  /** Takes its subtasks along. An operator can bring them back for 30 days. */
  async remove(access: OrgAccess, taskId: string): Promise<void> {
    const { orgId, userId } = access;
    await this.db.tenant(access, async (tx) => {
      const { projectId } = await requireInTask(tx, access, taskId, 'task.delete');
      await lockBoard(tx, orgId, projectId);
      const removed = await tx
        .updateTable('tasks')
        .set({ deleted_at: sql<Date>`now()` })
        .where('org_id', '=', orgId)
        .where('project_id', '=', projectId)
        .where((eb) => eb.or([eb('id', '=', taskId), eb('parent_id', '=', taskId)]))
        .where('deleted_at', 'is', null)
        .returning(['id', 'version'])
        .execute();
      await recordActivity(
        tx,
        ...removed.map(({ id }) => ({
          orgId,
          projectId,
          taskId: id,
          actorUserId: userId,
          action: 'task.deleted',
        })),
      );
      await appendEvent(
        tx,
        ...removed.map(({ id, version }) => ({
          type: 'task.deleted',
          orgId,
          aggregateId: id,
          aggregateVersion: version,
          payload: { projectId, actorUserId: userId },
        })),
      );
    });
  }
}

/** Work goes only to people who can open it. */
async function requireAssignable(
  tx: TenantTx,
  orgId: string,
  projectId: string,
  userId: string,
): Promise<void> {
  if (!(await canOpenProject(tx, orgId, userId, projectId))) {
    throw new AppError('invalid_reference', 'That person cannot open this project');
  }
}

/** A deleted parent still exists in the database, so the foreign key alone would accept it. */
async function requireParent(
  tx: TenantTx,
  orgId: string,
  projectId: string,
  parentId: string,
): Promise<void> {
  const parent = await tx
    .selectFrom('tasks')
    .select('id')
    .where('org_id', '=', orgId)
    .where('project_id', '=', projectId)
    .where('id', '=', parentId)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
  if (!parent) throw new AppError('invalid_reference', 'The parent task does not exist in this project');
}

type Fields = Required<{ [Key in keyof UpdateTask]: Exclude<UpdateTask[Key], undefined> }>;

/** Locks the task, so what is compared here is still true when it is written. */
async function readFields(
  tx: TenantTx,
  orgId: string,
  taskId: string,
): Promise<{ version: number; fields: Fields }> {
  const row = await tx
    .selectFrom('tasks')
    .select(['version', 'title', 'description', 'priority', 'assignee_user_id', 'milestone_id', 'estimate'])
    .select([dateText('start_date').as('start_date'), dateText('due_date').as('due_date')])
    .where('org_id', '=', orgId)
    .where('id', '=', taskId)
    .where('deleted_at', 'is', null)
    .forUpdate()
    .executeTakeFirst();
  if (!row) throw new AppError('not_found');
  return {
    version: row.version,
    fields: {
      title: row.title,
      description: row.description,
      priority: taskPriorities[row.priority] ?? 'none',
      assigneeUserId: row.assignee_user_id,
      milestoneId: row.milestone_id,
      estimate: row.estimate === null ? null : Number(row.estimate),
      startDate: row.start_date,
      dueDate: row.due_date,
    },
  };
}

const definedOnly = (input: UpdateTask): Partial<Fields> =>
  Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined));

function differences(before: Fields, after: Fields): Record<string, Json> {
  const changed = (Object.keys(before) as (keyof Fields)[]).filter((key) => before[key] !== after[key]);
  return Object.fromEntries(
    // A description can be long, and the history is for reading.
    changed.map((key) => [key, key === 'description' ? true : [before[key], after[key]]]),
  );
}

function filters({ userId }: OrgAccess, query: TaskQuery) {
  const conditions = [sql<SqlBool>`true`];
  const add = (condition: ReturnType<typeof sql<SqlBool>>) => conditions.push(condition);
  const { statusId, category, closed, assignee, createdBy, priority } = query;
  const { labelId, milestoneId, parentId, dueFrom, dueTo, sort } = query;
  if (statusId) add(sql`t.status_id = ${statusId}`);
  if (category) add(sql`s.category = ${category}`);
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

/** The best matches first. Someone who types a key wants that task. */
async function search(
  tx: TenantTx,
  orgId: string,
  text: string,
  projectIds: readonly string[],
): Promise<string[]> {
  const [, key, number] = /^([a-z][a-z0-9]{1,9})-(\d{1,9})$/i.exec(text) ?? [];
  if (key && number) {
    const { rows } = await sql<{ id: string }>`
      select t.id from core.tasks t join core.projects p on p.org_id = t.org_id and p.id = t.project_id
      where t.org_id = ${orgId} and p.key = ${key.toUpperCase()} and t.number = ${Number(number)}
        and t.project_id = any(${projectIds}::uuid[])`.execute(tx);
    if (rows.length > 0) return rows.map((row) => row.id);
  }
  // Row-level security keeps the text index from being used directly, so a reviewed function does the search.
  const { rows } = await sql<{ task_id: string }>`
    select task_id from app.search_task_ids(${text}, ${projectIds}::uuid[], ${maxMatches})`.execute(tx);
  return rows.map((row) => row.task_id);
}
