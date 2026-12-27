import { Injectable } from '@nestjs/common';
import type { SetStatus, WorkflowStatus } from '@saas/contracts';
import { sql } from 'kysely';

import { CoreDb, type TenantTx } from '../../../platform/database/core-db.js';
import { AppError } from '../../../platform/errors/app-error.js';
import { explaining } from '../../../platform/errors/problem.js';
import { appendEvent } from '../../../platform/events/event.js';
import type { OrgAccess } from '../../../platform/http/access.js';
import { requireInProject } from '../../access/index.js';
import { rankBetween } from '../domain/rank.js';
import { isClosed, lastRank, lockBoard } from './board.js';
import { readStatuses } from './workflow-queries.js';

const maxStatuses = 30;
const rules = {
  workflow_statuses_name_key: ['conflict', 'This project already has a status with that name'],
} as const;
const starting: SetStatus[] = [
  { name: 'Backlog', category: 'backlog', wipLimit: null },
  { name: 'To do', category: 'todo', wipLimit: null },
  { name: 'In progress', category: 'in_progress', wipLimit: null },
  { name: 'Done', category: 'done', wipLimit: null },
];

/** Gives a new project its numbering and its first columns. Part of creating one. */
export async function prepareBoard(tx: TenantTx, orgId: string, projectId: string): Promise<void> {
  await tx.insertInto('project_counters').values({ org_id: orgId, project_id: projectId }).execute();
  await tx
    .insertInto('workflow_statuses')
    .values(
      starting.map(({ name, category }, position) => ({
        org_id: orgId,
        project_id: projectId,
        name,
        category,
        position,
      })),
    )
    .execute();
}

/** The statuses of a project, which are the columns of its board. */
@Injectable()
export class Workflow {
  constructor(private readonly db: CoreDb) {}

  async list(access: OrgAccess, projectId: string): Promise<{ data: WorkflowStatus[] }> {
    return await this.db.tenant(access, async (tx) => {
      await requireInProject(tx, access, projectId, 'project.read');
      return { data: await readStatuses(tx, access.orgId, projectId) };
    });
  }

  async create(access: OrgAccess, projectId: string, input: SetStatus): Promise<WorkflowStatus> {
    return await this.change(access, projectId, async (tx, statuses) => {
      if (statuses.length >= maxStatuses) {
        throw new AppError('rule_violated', `A project can have ${maxStatuses} statuses`);
      }
      const { id } = await tx
        .insertInto('workflow_statuses')
        .values((eb) => ({
          org_id: access.orgId,
          project_id: projectId,
          name: input.name,
          category: input.category,
          wip_limit: input.wipLimit,
          position: eb
            .selectFrom('workflow_statuses')
            .select(sql<number>`coalesce(max(position), 0) + 1`.as('next'))
            .where('org_id', '=', access.orgId)
            .where('project_id', '=', projectId),
        }))
        .returning('id')
        .executeTakeFirstOrThrow();
      return { id, ...input };
    });
  }

  /** Replaces all of it, so sending it twice changes nothing more. */
  async set(
    access: OrgAccess,
    projectId: string,
    statusId: string,
    input: SetStatus,
  ): Promise<WorkflowStatus> {
    return await this.change(access, projectId, async (tx, statuses) => {
      const before = statuses.find((status) => status.id === statusId);
      if (!before) throw new AppError('not_found');
      // Its tasks would have to be completed or reopened all at once, which nobody asked for.
      if (
        isClosed(before.category) !== isClosed(input.category) &&
        (await holdsTasks(tx, access.orgId, projectId, statusId))
      ) {
        throw new AppError('rule_violated', 'Move its tasks first: this would close or reopen all of them');
      }
      await tx
        .updateTable('workflow_statuses')
        .set({ name: input.name, category: input.category, wip_limit: input.wipLimit })
        .where('org_id', '=', access.orgId)
        .where('id', '=', statusId)
        .execute();
      return { id: statusId, ...input };
    });
  }

  async order(
    access: OrgAccess,
    projectId: string,
    statusIds: readonly string[],
  ): Promise<{ data: WorkflowStatus[] }> {
    return await this.change(access, projectId, async (tx, statuses) => {
      const given = new Set(statusIds);
      const complete = statuses.every(({ id }) => given.has(id)) && statusIds.length === statuses.length;
      if (!complete) throw new AppError('invalid_reference', 'Name every status of the project once');
      await sql`
        update core.workflow_statuses s set position = o.position
        from unnest(${statusIds}::uuid[]) with ordinality o (id, position)
        where s.org_id = ${access.orgId} and s.project_id = ${projectId} and s.id = o.id`.execute(tx);
      return { data: await readStatuses(tx, access.orgId, projectId) };
    });
  }

  async remove(
    access: OrgAccess,
    projectId: string,
    statusId: string,
    moveTo: string | undefined,
  ): Promise<void> {
    await this.change(access, projectId, async (tx, statuses) => {
      const status = statuses.find(({ id }) => id === statusId);
      if (!status) throw new AppError('not_found');
      if (statuses.length === 1) throw new AppError('rule_violated', 'A project needs at least one status');
      if (moveTo === undefined && (await holdsTasks(tx, access.orgId, projectId, statusId))) {
        throw new AppError('rule_violated', 'Name the status that its tasks move to, in moveTo');
      }
      // Without moveTo, only deleted tasks can be left in it. They need a status too, if they are ever restored.
      const target = statuses.find(({ id }) => id !== statusId && (moveTo === undefined || id === moveTo));
      if (!target) throw new AppError('invalid_reference', 'moveTo is not another status of this project');
      await moveAll(tx, access, projectId, status, target);
      await tx
        .deleteFrom('workflow_statuses')
        .where('org_id', '=', access.orgId)
        .where('id', '=', statusId)
        .execute();
    });
  }

  private async change<T>(
    access: OrgAccess,
    projectId: string,
    work: (tx: TenantTx, statuses: WorkflowStatus[]) => Promise<T>,
  ): Promise<T> {
    return await explaining(rules, () =>
      this.db.tenant(access, async (tx) => {
        await requireInProject(tx, access, projectId, 'workflow.manage');
        await lockBoard(tx, access.orgId, projectId);
        const result = await work(tx, await readStatuses(tx, access.orgId, projectId));
        await appendEvent(tx, {
          type: 'workflow.changed',
          orgId: access.orgId,
          aggregateId: projectId,
          payload: { actorUserId: access.userId },
        });
        return result;
      }),
    );
  }
}

async function holdsTasks(
  tx: TenantTx,
  orgId: string,
  projectId: string,
  statusId: string,
): Promise<boolean> {
  const task = await tx
    .selectFrom('tasks')
    .select('id')
    .where('org_id', '=', orgId)
    .where('project_id', '=', projectId)
    .where('status_id', '=', statusId)
    .where('deleted_at', 'is', null)
    .limit(1)
    .executeTakeFirst();
  return task !== undefined;
}

/** Puts them below what is already there, in the order they had. One statement, as there can be thousands. */
async function moveAll(
  tx: TenantTx,
  { orgId, userId }: OrgAccess,
  projectId: string,
  from: WorkflowStatus,
  to: WorkflowStatus,
): Promise<void> {
  // Longer than the position it starts from, so every new one sorts after it. Never ends in 0.
  const start = rankBetween(await lastRank(tx, orgId, projectId, to.id), null);
  await sql`
    with ordered as (
      select id, row_number() over (order by rank, id) as n from core.tasks
      where org_id = ${orgId} and project_id = ${projectId} and status_id = ${from.id}
    ), moved as (
      update core.tasks t set status_id = ${to.id}, rank = ${start}::text || lpad(o.n::text, 9, '0') || '5',
        completed_at = case when ${isClosed(to.category)}::boolean then coalesce(t.completed_at, now()) end
      from ordered o where t.org_id = ${orgId} and t.id = o.id
      returning t.id, t.deleted_at
    )
    insert into core.task_activity (org_id, project_id, task_id, actor_user_id, action, changes)
    select ${orgId}, ${projectId}, id, ${userId}, 'task.updated',
      ${JSON.stringify({ status: [from.name, to.name] })}::jsonb
    from moved where deleted_at is null`.execute(tx);
}
