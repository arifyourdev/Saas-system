import { Injectable } from '@nestjs/common';
import type { Board, BoardQuery, MoveTask, StatusCategory, TaskDetail } from '@saas/contracts';
import { sql } from 'kysely';

import { CoreDb, type TenantTx } from '../../../platform/database/core-db.js';
import { keepPlan } from '../../../platform/database/prepared.js';
import { AppError } from '../../../platform/errors/app-error.js';
import { appendEvent } from '../../../platform/events/event.js';
import type { OrgAccess } from '../../../platform/http/access.js';
import { encodeCursor } from '../../../platform/http/cursor.js';
import { readVisibleProjectIds, requireInProject } from '../../access/index.js';
import { rankBetween } from '../domain/rank.js';
import { recordActivity } from './activity.js';
import {
  filterTasks,
  readTask,
  requireInTask,
  selectTasks,
  toTask,
  type TaskFilter,
} from './task-queries.js';
import { readStatuses, readStatus } from './workflow-queries.js';

/** For a list in the order of the board. The columns of a project share one sequence of positions each. */
export const boardOrder = { by: sql`t.rank`, type: 'text', id: sql`t.id` } as const;

@Injectable()
export class Boards {
  constructor(private readonly db: CoreDb) {}

  async read(access: OrgAccess, projectId: string, { limit, ...filter }: BoardQuery): Promise<Board> {
    return await this.db.tenant(access, async (tx) => {
      await requireInProject(tx, access, projectId, 'project.read');
      const visible = await readVisibleProjectIds(tx, access);
      const statuses = await readStatuses(tx, access.orgId, projectId);
      const everything = Object.values(filter).every((value) => value === undefined);
      const totals = await tx
        .selectFrom('tasks as t')
        .$if(everything, (query) => query.modifyFront(keepPlan))
        .select(['t.status_id', sql<number>`count(*)::int`.as('n')])
        .where('t.org_id', '=', access.orgId)
        .where('t.project_id', '=', projectId)
        .where('t.deleted_at', 'is', null)
        .where(filterTasks(access, filter))
        .groupBy('t.status_id')
        .execute();
      const tasks = await selectTops(tx, access, projectId, visible, limit + 1, filter)
        .$if(everything, (query) => query.modifyFront(keepPlan))
        .execute();
      const columns = statuses.map((status) => {
        const rows = tasks.filter((task) => task.status_id === status.id);
        const last = rows.length > limit ? rows[limit - 1] : undefined;
        return {
          status,
          total: totals.find((row) => row.status_id === status.id)?.n ?? 0,
          tasks: rows.slice(0, limit).map(toTask),
          nextCursor: last ? encodeCursor({ position: last.rank, id: last.id }) : null,
        };
      });
      return { columns };
    });
  }

  /**
   * Needs no version: two people moving the same card is normal, and the last one wins. Moving it to where it
   * already is changes nothing, so this can be retried.
   */
  async move(access: OrgAccess, taskId: string, { statusId, beforeTaskId }: MoveTask): Promise<TaskDetail> {
    const { orgId, userId } = access;
    return await this.db.tenant(access, async (tx) => {
      const place = await requireInTask(tx, access, taskId, 'task.update');
      await lockBoard(tx, orgId, place.projectId);
      const task = await tx
        .selectFrom('tasks as t')
        .innerJoin('workflow_statuses as s', (join) =>
          join.onRef('s.org_id', '=', 't.org_id').onRef('s.id', '=', 't.status_id'),
        )
        .select(['t.status_id', 't.rank', 's.name'])
        .where('t.org_id', '=', orgId)
        .where('t.id', '=', taskId)
        .where('t.deleted_at', 'is', null)
        .executeTakeFirst();
      if (!task) throw new AppError('not_found');
      const status = await readStatus(tx, orgId, place.projectId, statusId);
      if (!status) throw new AppError('invalid_reference', 'That status does not exist in this project');

      const below = beforeTaskId === null ? null : await rankOf(tx, orgId, statusId, beforeTaskId);
      if (beforeTaskId === taskId || (await isThere(tx, orgId, place.projectId, taskId, statusId, below))) {
        return await readTask(tx, access, place);
      }
      const above = await lastRank(tx, orgId, place.projectId, statusId, { below, except: taskId });
      const { version } = await tx
        .updateTable('tasks')
        .set({
          status_id: statusId,
          rank: rankBetween(above, below),
          completed_at: isClosed(status.category) ? sql<Date>`coalesce(completed_at, now())` : null,
        })
        .where('org_id', '=', orgId)
        .where('id', '=', taskId)
        .returning('version')
        .executeTakeFirstOrThrow();
      const changed = task.status_id === statusId ? 'rank' : 'status';
      if (changed === 'status') {
        await recordActivity(tx, {
          orgId,
          projectId: place.projectId,
          taskId,
          actorUserId: userId,
          action: 'task.updated',
          // By name, because the status itself may be deleted later.
          changes: { status: [task.name, status.name] },
        });
      }
      await appendEvent(tx, {
        type: 'task.updated',
        orgId,
        aggregateId: taskId,
        aggregateVersion: version,
        payload: { projectId: place.projectId, changed: [changed], statusId, actorUserId: userId },
      });
      return await readTask(tx, access, place);
    });
  }
}

/** The first tasks of every column, in the order of the board. */
function selectTops(
  tx: TenantTx,
  access: OrgAccess,
  projectId: string,
  visible: readonly string[],
  perColumn: number,
  filter: TaskFilter,
) {
  const tops = sql`
    select top.id from core.workflow_statuses s cross join lateral (
      select t.id from core.tasks t
      where t.org_id = ${access.orgId} and t.project_id = ${projectId} and t.status_id = s.id
        and t.deleted_at is null and ${filterTasks(access, filter)}
      order by t.rank, t.id limit ${perColumn}
    ) top
    where s.org_id = ${access.orgId} and s.project_id = ${projectId}`;
  return selectTasks(tx, access.orgId, tops, visible).select('t.rank').orderBy('t.rank').orderBy('t.id');
}

export const isClosed = (category: StatusCategory): boolean =>
  category === 'done' || category === 'cancelled';

/**
 * Everything that gives a task a number or a position in this project takes turns from here until the
 * transaction ends. Otherwise two cards could land on the same position. Take it before locking any task.
 */
export async function lockBoard(tx: TenantTx, orgId: string, projectId: string): Promise<void> {
  await tx
    .selectFrom('project_counters')
    .select('project_id')
    .where('org_id', '=', orgId)
    .where('project_id', '=', projectId)
    .forUpdate()
    .executeTakeFirstOrThrow();
}

/** The last position of a column, or the last one above another. Counts deleted tasks, which may come back. */
export async function lastRank(
  tx: TenantTx,
  orgId: string,
  projectId: string,
  statusId: string,
  { below = null, except }: { below?: string | null; except?: string } = {},
): Promise<string | null> {
  let query = tx
    .selectFrom('tasks')
    .select('rank')
    .where('org_id', '=', orgId)
    .where('project_id', '=', projectId)
    .where('status_id', '=', statusId);
  if (below !== null) query = query.where('rank', '<', below);
  if (except !== undefined) query = query.where('id', '<>', except);
  return (await query.orderBy('rank', 'desc').limit(1).executeTakeFirst())?.rank ?? null;
}

async function rankOf(tx: TenantTx, orgId: string, statusId: string, taskId: string): Promise<string> {
  const row = await tx
    .selectFrom('tasks')
    .select('rank')
    .where('org_id', '=', orgId)
    .where('id', '=', taskId)
    .where('status_id', '=', statusId)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
  // Someone may have moved it since the board was drawn.
  if (!row) throw new AppError('invalid_reference', 'The task to place it above is not in that column');
  return row.rank;
}

/** Whether the task is already the last one above that position. */
async function isThere(
  tx: TenantTx,
  orgId: string,
  projectId: string,
  taskId: string,
  statusId: string,
  below: string | null,
): Promise<boolean> {
  let query = tx
    .selectFrom('tasks')
    .select('id')
    .where('org_id', '=', orgId)
    .where('project_id', '=', projectId)
    .where('status_id', '=', statusId)
    .where('deleted_at', 'is', null);
  if (below !== null) query = query.where('rank', '<', below);
  return (await query.orderBy('rank', 'desc').limit(1).executeTakeFirst())?.id === taskId;
}
