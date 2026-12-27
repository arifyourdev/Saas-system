import { Injectable } from '@nestjs/common';
import { z } from 'zod';

import type { TenantTx, Tx } from '../../../platform/database/core-db.js';
import { appendEvent, type DomainEvent, type EventConsumer } from '../../../platform/events/event.js';
import { canOpenProject } from '../../access/index.js';
import { recordActivity } from '../application/activity.js';
import { idArray } from '../application/task-queries.js';

const leftProject = z.object({ userId: z.uuid() });

/**
 * When someone leaves the organization or a project, their unfinished tasks there go back to nobody, so that the
 * team sees them. Finished tasks keep their name, and the history says who had each one.
 */
@Injectable()
export class ReleaseWork implements EventConsumer {
  readonly name = 'release-work';
  readonly eventTypes = ['member.removed', 'project.member_removed'];

  async handle(anyTx: Tx, { type, orgId, aggregateId, payload }: DomainEvent): Promise<void> {
    if (!orgId) return;
    const tx = anyTx as TenantTx; // the event names an organization, so the transaction belongs to it
    if (type === 'member.removed') {
      const member = await tx
        .selectFrom('organization_members')
        .select('status')
        .where('org_id', '=', orgId)
        .where('user_id', '=', aggregateId)
        .executeTakeFirst();
      // Invited back while this waited in the queue.
      if (member?.status === 'removed') await release(tx, orgId, aggregateId, null);
      return;
    }
    const { userId } = leftProject.parse(payload);
    // They may still see it through a team, or because it is open to everyone.
    if (!(await canOpenProject(tx, orgId, userId, aggregateId))) {
      await release(tx, orgId, userId, aggregateId);
    }
  }
}

async function release(tx: TenantTx, orgId: string, userId: string, projectId: string | null): Promise<void> {
  let open = tx
    .selectFrom('tasks')
    .select('id')
    .where('org_id', '=', orgId)
    .where('assignee_user_id', '=', userId)
    .where('completed_at', 'is', null)
    .where('deleted_at', 'is', null);
  if (projectId) open = open.where('project_id', '=', projectId);
  // In a fixed order, so that two jobs cannot wait for each other.
  const ids = (await open.orderBy('id').forUpdate().execute()).map((task) => task.id);
  const released = await tx
    .updateTable('tasks')
    .set({ assignee_user_id: null })
    .where('org_id', '=', orgId)
    .where('id', '=', idArray(ids))
    .returning(['id', 'project_id', 'version'])
    .execute();
  let watched = tx.deleteFrom('task_watchers').where('org_id', '=', orgId).where('user_id', '=', userId);
  if (projectId) {
    watched = watched.where(
      'task_id',
      'in',
      tx.selectFrom('tasks').select('id').where('org_id', '=', orgId).where('project_id', '=', projectId),
    );
  }
  await watched.execute();
  // In portions, because one statement can carry only so many values.
  for (let start = 0; start < released.length; start += 1000) {
    const some = released.slice(start, start + 1000);
    await recordActivity(
      tx,
      ...some.map((task) => ({
        orgId,
        projectId: task.project_id,
        taskId: task.id,
        actorUserId: null,
        action: 'task.updated',
        changes: { assigneeUserId: [userId, null] },
      })),
    );
    await appendEvent(
      tx,
      ...some.map((task) => ({
        type: 'task.updated',
        orgId,
        aggregateId: task.id,
        aggregateVersion: task.version,
        payload: { projectId: task.project_id, changed: ['assigneeUserId'], assigneeUserId: null },
      })),
    );
  }
}
