import { Injectable } from '@nestjs/common';
import type { CreateMilestone, Milestone, PageQuery, UpdateMilestone } from '@saas/contracts';
import { sql } from 'kysely';

import { CoreDb, type TenantTx } from '../../../platform/database/core-db.js';
import { AppError } from '../../../platform/errors/app-error.js';
import { appendEvent } from '../../../platform/events/event.js';
import type { OrgAccess } from '../../../platform/http/access.js';
import { readPage } from '../../../platform/http/page.js';
import { requireInProject } from '../../access/index.js';
import { dateText, taskCounts } from './project-queries.js';

@Injectable()
export class Milestones {
  constructor(private readonly db: CoreDb) {}

  /** The next one due first, and those without a date last. */
  async list(access: OrgAccess, projectId: string, page: PageQuery) {
    const { rows, nextCursor } = await this.db.tenant(access, async (tx) => {
      await requireInProject(tx, access, projectId, 'project.read');
      return await readPage(selectMilestones(tx, access.orgId, projectId), page, {
        by: sql`coalesce(m.due_date, 'infinity')`,
        type: 'date',
        id: sql`m.id`,
      });
    });
    return { data: rows.map(toMilestone), nextCursor };
  }

  async create(access: OrgAccess, projectId: string, input: CreateMilestone): Promise<Milestone> {
    return await this.db.tenant(access, (tx) => createMilestone(tx, access, projectId, input));
  }

  async update(
    access: OrgAccess,
    projectId: string,
    milestoneId: string,
    version: number,
    input: UpdateMilestone,
  ): Promise<Milestone> {
    return await this.db.tenant(access, async (tx) => {
      await requireInProject(tx, access, projectId, 'milestone.manage');
      const before = await readMilestone(tx, access.orgId, projectId, milestoneId);
      const updated = await tx
        .updateTable('milestones')
        .set({
          name: input.name ?? before.name,
          description: input.description ?? before.description,
          due_date: input.dueDate === undefined ? before.dueDate : input.dueDate,
          ...(input.completed !== undefined && {
            completed_at: input.completed ? sql<Date>`coalesce(completed_at, now())` : null,
          }),
        })
        .where('org_id', '=', access.orgId)
        .where('id', '=', milestoneId)
        .where('version', '=', version)
        .executeTakeFirst();
      if (updated.numUpdatedRows === 0n) throw new AppError('version_conflict');
      await announce(tx, access, projectId, 'milestone.updated', milestoneId);
      return await readMilestone(tx, access.orgId, projectId, milestoneId);
    });
  }

  /** Its tasks stay, without a milestone. */
  async remove(access: OrgAccess, projectId: string, milestoneId: string): Promise<void> {
    await this.db.tenant(access, async (tx) => {
      await requireInProject(tx, access, projectId, 'milestone.manage');
      const removed = await tx
        .deleteFrom('milestones')
        .where('org_id', '=', access.orgId)
        .where('project_id', '=', projectId)
        .where('id', '=', milestoneId)
        .executeTakeFirst();
      if (removed.numDeletedRows === 0n) throw new AppError('not_found');
      await announce(tx, access, projectId, 'milestone.deleted', milestoneId);
    });
  }
}

/** In a transaction that can hold more. */
export async function createMilestone(
  tx: TenantTx,
  access: OrgAccess,
  projectId: string,
  input: CreateMilestone,
): Promise<Milestone> {
  await requireInProject(tx, access, projectId, 'milestone.manage');
  const { id } = await tx
    .insertInto('milestones')
    .values({
      org_id: access.orgId,
      project_id: projectId,
      name: input.name,
      description: input.description,
      due_date: input.dueDate,
    })
    .returning('id')
    .executeTakeFirstOrThrow();
  await announce(tx, access, projectId, 'milestone.created', id);
  return await readMilestone(tx, access.orgId, projectId, id);
}

const announce = (tx: TenantTx, access: OrgAccess, projectId: string, type: string, milestoneId: string) =>
  appendEvent(tx, {
    type,
    orgId: access.orgId,
    aggregateId: milestoneId,
    payload: { projectId, actorUserId: access.userId },
  });

const selectMilestones = (tx: TenantTx, orgId: string, projectId: string) =>
  tx
    .selectFrom('milestones as m')
    .select([
      'm.id',
      'm.name',
      'm.description',
      dateText('m.due_date').as('due_date'),
      'm.completed_at',
      'm.version',
      taskCounts(tx)
        .whereRef('t.org_id', '=', sql.ref('m.org_id'))
        .whereRef('t.project_id', '=', sql.ref('m.project_id'))
        .whereRef('t.milestone_id', '=', sql.ref('m.id'))
        .as('tasks'),
    ])
    .where('m.org_id', '=', orgId)
    .where('m.project_id', '=', projectId);

type MilestoneRow = Awaited<ReturnType<ReturnType<typeof selectMilestones>['executeTakeFirstOrThrow']>>;
const toMilestone = (row: MilestoneRow): Milestone => ({
  id: row.id,
  name: row.name,
  description: row.description,
  dueDate: row.due_date,
  completedAt: row.completed_at?.toISOString() ?? null,
  tasks: { open: row.tasks?.[0] ?? 0, closed: row.tasks?.[1] ?? 0 },
  version: row.version,
});

async function readMilestone(
  tx: TenantTx,
  orgId: string,
  projectId: string,
  milestoneId: string,
): Promise<Milestone> {
  const row = await selectMilestones(tx, orgId, projectId).where('m.id', '=', milestoneId).executeTakeFirst();
  if (!row) throw new AppError('not_found');
  return toMilestone(row);
}
