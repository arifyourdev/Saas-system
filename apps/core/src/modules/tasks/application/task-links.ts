import { Injectable } from '@nestjs/common';
import type { TaskDetail } from '@saas/contracts';

import { CoreDb, type TenantTx } from '../../../platform/database/core-db.js';
import type { Json } from '../../../platform/database/schema.js';
import { AppError } from '../../../platform/errors/app-error.js';
import { explaining } from '../../../platform/errors/problem.js';
import { appendEvent } from '../../../platform/events/event.js';
import type { OrgAccess } from '../../../platform/http/access.js';
import { recordActivity } from './activity.js';
import { readTask, requireInTask, watch, type TaskPlace } from './task-queries.js';

const maxLabels = 20;
const maxBlockers = 50;
const rules = {
  task_labels_org_id_label_id_fkey: ['not_found', 'That label does not exist'],
  task_dependencies_no_cycle: ['rule_violated', 'These tasks would wait for each other'],
} as const;

/** What a task is connected to. Adding or removing something twice changes nothing more. */
@Injectable()
export class TaskLinks {
  constructor(private readonly db: CoreDb) {}

  async addLabel(access: OrgAccess, taskId: string, labelId: string): Promise<TaskDetail> {
    const { orgId } = access;
    return await explaining(rules, () =>
      this.db.tenant(access, async (tx) => {
        const place = await requireInTask(tx, access, taskId, 'task.update');
        const added = await tx
          .insertInto('task_labels')
          .values({ org_id: orgId, task_id: taskId, label_id: labelId })
          .onConflict((conflict) => conflict.doNothing())
          .executeTakeFirst();
        if (added.numInsertedOrUpdatedRows) {
          await announce(tx, access, place, 'task.label_added', 'labels', { labelId });
        }
        const task = await readTask(tx, access, place);
        if (task.labelIds.length > maxLabels) {
          throw new AppError('rule_violated', `A task can have ${maxLabels} labels`);
        }
        return task;
      }),
    );
  }

  async removeLabel(access: OrgAccess, taskId: string, labelId: string): Promise<void> {
    await this.db.tenant(access, async (tx) => {
      const place = await requireInTask(tx, access, taskId, 'task.update');
      const removed = await tx
        .deleteFrom('task_labels')
        .where('org_id', '=', access.orgId)
        .where('task_id', '=', taskId)
        .where('label_id', '=', labelId)
        .executeTakeFirst();
      if (removed.numDeletedRows === 0n) throw new AppError('not_found');
      await announce(tx, access, place, 'task.label_removed', 'labels', { labelId });
    });
  }

  /** The blocker can be in another project, if the person can see that one too. */
  async addBlocker(access: OrgAccess, taskId: string, blockerId: string): Promise<TaskDetail> {
    return await this.db.tenant(access, (tx) => addBlocker(tx, access, taskId, blockerId));
  }

  async removeBlocker(access: OrgAccess, taskId: string, blockerId: string): Promise<void> {
    await this.db.tenant(access, async (tx) => {
      const place = await requireInTask(tx, access, taskId, 'task.update');
      await requireInTask(tx, access, blockerId, 'project.read');
      const removed = await tx
        .deleteFrom('task_dependencies')
        .where('org_id', '=', access.orgId)
        .where('blocker_task_id', '=', blockerId)
        .where('blocked_task_id', '=', taskId)
        .executeTakeFirst();
      if (removed.numDeletedRows === 0n) throw new AppError('not_found');
      await announce(tx, access, place, 'task.blocker_removed', 'blockers', { taskId: blockerId });
    });
  }

  async watch(access: OrgAccess, taskId: string): Promise<void> {
    await this.db.tenant(access, async (tx) => {
      await requireInTask(tx, access, taskId, 'project.read');
      await watch(tx, access.orgId, taskId, [access.userId]);
    });
  }

  async unwatch(access: OrgAccess, taskId: string): Promise<void> {
    await this.db.tenant(access, async (tx) => {
      await requireInTask(tx, access, taskId, 'project.read');
      await tx
        .deleteFrom('task_watchers')
        .where('org_id', '=', access.orgId)
        .where('task_id', '=', taskId)
        .where('user_id', '=', access.userId)
        .execute();
    });
  }
}

/** In a transaction that can hold more. */
export async function addBlocker(
  tx: TenantTx,
  access: OrgAccess,
  taskId: string,
  blockerId: string,
): Promise<TaskDetail> {
  return await explaining(rules, async () => {
    const place = await requireInTask(tx, access, taskId, 'task.update');
    await requireInTask(tx, access, blockerId, 'project.read');
    const added = await tx
      .insertInto('task_dependencies')
      .values({
        org_id: access.orgId,
        blocker_task_id: blockerId,
        blocked_task_id: taskId,
        created_by: access.userId,
      })
      .onConflict((conflict) => conflict.doNothing())
      .executeTakeFirst();
    if (added.numInsertedOrUpdatedRows) {
      // By ID: the key of a task in a hidden project would tell readers of this history that it exists.
      await announce(tx, access, place, 'task.blocker_added', 'blockers', { taskId: blockerId });
    }
    const task = await readTask(tx, access, place);
    if (task.blockedBy.length > maxBlockers) {
      throw new AppError('rule_violated', `A task can wait for ${maxBlockers} others`);
    }
    return task;
  });
}

async function announce(
  tx: TenantTx,
  { orgId, userId }: OrgAccess,
  { id, projectId }: TaskPlace,
  action: string,
  field: string,
  changes: Record<string, Json>,
): Promise<void> {
  await recordActivity(tx, { orgId, projectId, taskId: id, actorUserId: userId, action, changes });
  await appendEvent(tx, {
    type: 'task.updated',
    orgId,
    aggregateId: id,
    payload: { projectId, changed: [field], actorUserId: userId },
  });
}
