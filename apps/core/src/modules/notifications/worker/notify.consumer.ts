import { Injectable } from '@nestjs/common';
import type { NotificationType, OrgPermission } from '@saas/contracts';
import { sql } from 'kysely';
import { z } from 'zod';

import type { TenantTx, Tx } from '../../../platform/database/core-db.js';
import { appendEvent, type DomainEvent, type EventConsumer } from '../../../platform/events/event.js';
import { readHolders, whoCanOpen } from '../../access/index.js';
import { detailsSchema, type Details } from '../application/notification-queries.js';
import { readChannels } from '../application/preferences.js';

const id = z.uuid();
const actorUserId = id.nullable().default(null);
/** What this reads from each event. */
const payloads = {
  'task.created': z.object({ projectId: id, assigneeUserId: id.nullable(), actorUserId }),
  'task.updated': z.object({
    projectId: id,
    changed: z.array(z.string()),
    assigneeUserId: id.nullish(),
    statusId: id.optional(),
    actorUserId,
  }),
  'task.due_soon': z.object({ dueDate: z.iso.date() }),
  'comment.created': z.object({ projectId: id, taskId: id, mentionedUserIds: z.array(id), actorUserId }),
  'project.member_set': z.object({ userId: id, role: z.tuple([id.nullable(), id]), actorUserId }),
  'file.rejected': z.object({ projectId: id, taskId: id, actorUserId: id }),
  'ai.proposal_waiting': z.object({ projectId: id, conversationId: id, recipientUserId: id }),
};

/** About the organization, for those who hold a permission. The notification has the name of the event. */
const ofOrganization = {
  'billing.payment_failed': 'billing.manage',
  'billing.trial_ending': 'billing.manage',
  'billing.plan_ended': 'billing.manage',
  'usage.warned': 'billing.read',
} as const satisfies Partial<Record<NotificationType, OrgPermission>>;

interface News {
  type: NotificationType;
  userIds: string[];
  details?: Details;
}
interface Occasion {
  /** null for what concerns the organization as a whole. */
  projectId: string | null;
  taskId: string | null;
  /** Nobody is told about what they did themselves. */
  actorUserId: string | null;
  /** The most personal first: someone who is mentioned need not also hear that there is a comment. */
  news: News[];
}

export const notificationCreated = 'notification.created';

/** Decides who should know about an event, and writes their notifications. */
@Injectable()
export class Notify implements EventConsumer {
  readonly name = 'notify';
  readonly eventTypes = [...Object.keys(payloads), 'comment.updated', ...Object.keys(ofOrganization)];

  async handle(anyTx: Tx, event: DomainEvent): Promise<void> {
    const { orgId } = event;
    if (!orgId) return;
    const tx = anyTx as TenantTx; // the event names an organization, so the transaction belongs to it
    const occasion = await read(tx, orgId, event);
    if (!occasion) return;
    const told = new Set(occasion.actorUserId === null ? [] : [occasion.actorUserId]);
    for (const { type, userIds, details = {} } of occasion.news) {
      const others = [...new Set(userIds)].filter((userId) => !told.has(userId));
      // Between the event and now, someone may have left the project or the organization.
      const readers = occasion.projectId
        ? await whoCanOpen(tx, orgId, occasion.projectId, others)
        : new Set(others);
      const channels = await readChannels(tx, orgId, type, [...readers]);
      others.forEach((userId) => told.add(userId));
      const rows = channels
        .filter(({ inApp, email }) => inApp || email)
        .map(({ userId, inApp, email }) => ({
          org_id: orgId,
          recipient_user_id: userId,
          type,
          dedupe_key: event.id,
          data: JSON.stringify(details),
          project_id: occasion.projectId,
          task_id: occasion.taskId,
          actor_user_id: occasion.actorUserId,
          in_app: inApp,
          email,
        }));
      // In portions, because one statement can carry only so many values.
      for (let start = 0; start < rows.length; start += 1000) {
        const created = await tx
          .insertInto('notifications')
          .values(rows.slice(start, start + 1000))
          .onConflict((conflict) => conflict.doNothing())
          .returning(['id', 'recipient_user_id', 'in_app', 'email'])
          .execute();
        await appendEvent(
          tx,
          ...created.map((row) => ({
            type: notificationCreated,
            orgId,
            aggregateId: row.id,
            payload: { recipientUserId: row.recipient_user_id, inApp: row.in_app, email: row.email },
          })),
        );
      }
    }
  }
}

async function read(tx: TenantTx, orgId: string, event: DomainEvent): Promise<Occasion | null> {
  const { type, aggregateId, payload } = event;
  switch (type) {
    case 'task.created': {
      const { assigneeUserId, ...rest } = payloads[type].parse(payload);
      const news: News[] = [{ type: 'task.assigned', userIds: assigneeUserId ? [assigneeUserId] : [] }];
      return { ...rest, taskId: aggregateId, news };
    }
    case 'task.updated': {
      const { projectId, changed, assigneeUserId, statusId, actorUserId } = payloads[type].parse(payload);
      const news: News[] = [];
      if (assigneeUserId) news.push({ type: 'task.assigned', userIds: [assigneeUserId] });
      if (statusId && changed.includes('status')) {
        const status = await readStatusName(tx, orgId, statusId);
        const userIds = await readWatchers(tx, orgId, aggregateId);
        // By name, because the status itself may be deleted later.
        if (status) news.push({ type: 'task.status_changed', userIds, details: { status } });
      }
      return { projectId, taskId: aggregateId, actorUserId, news };
    }
    case 'task.due_soon': {
      const { dueDate } = payloads[type].parse(payload);
      const task = await readDueTask(tx, orgId, aggregateId, dueDate);
      if (!task?.assignee_user_id) return null;
      const news: News[] = [{ type, userIds: [task.assignee_user_id], details: { dueDate } }];
      return { projectId: task.project_id, taskId: aggregateId, actorUserId: null, news };
    }
    case 'comment.created':
    case 'comment.updated': {
      const { mentionedUserIds, ...rest } = payloads['comment.created'].parse(payload);
      const details = { commentId: aggregateId };
      const news: News[] = [{ type: 'comment.mentioned', userIds: mentionedUserIds, details }];
      if (type === 'comment.created') {
        const userIds = await readWatchers(tx, orgId, rest.taskId);
        news.push({ type, userIds, details });
      }
      return { ...rest, news };
    }
    case 'project.member_set': {
      const { userId, role, actorUserId } = payloads[type].parse(payload);
      // A changed role is not news of this kind.
      if (role[0] !== null) return null;
      const news: News[] = [{ type: 'project.added', userIds: [userId] }];
      return { projectId: aggregateId, taskId: null, actorUserId, news };
    }
    case 'file.rejected': {
      const { actorUserId: uploadedBy, ...rest } = payloads[type].parse(payload);
      const news: News[] = [{ type, userIds: [uploadedBy], details: { fileId: aggregateId } }];
      return { ...rest, actorUserId: null, news };
    }
    case 'ai.proposal_waiting': {
      const { projectId, conversationId, recipientUserId } = payloads[type].parse(payload);
      const news: News[] = [{ type, userIds: [recipientUserId], details: { conversationId } }];
      return { projectId, taskId: null, actorUserId: null, news };
    }
    case 'billing.payment_failed':
    case 'billing.trial_ending':
    case 'billing.plan_ended':
    case 'usage.warned': {
      const userIds = await readHolders(tx, orgId, ofOrganization[type]);
      const news: News[] = [{ type, userIds, details: detailsSchema.parse(payload) }];
      return { projectId: null, taskId: null, actorUserId: null, news };
    }
    default:
      return null;
  }
}

async function readWatchers(tx: TenantTx, orgId: string, taskId: string): Promise<string[]> {
  const rows = await tx
    .selectFrom('task_watchers')
    .select('user_id')
    .where('org_id', '=', orgId)
    .where('task_id', '=', taskId)
    .execute();
  return rows.map((row) => row.user_id);
}

/** Nothing if it was finished, moved to another day or deleted while the event waited. */
async function readDueTask(tx: TenantTx, orgId: string, taskId: string, dueDate: string) {
  return await tx
    .selectFrom('tasks')
    .select(['project_id', 'assignee_user_id'])
    .where('org_id', '=', orgId)
    .where('id', '=', taskId)
    .where('due_date', '=', sql<Date>`${dueDate}::date`)
    .where('completed_at', 'is', null)
    .where('deleted_at', 'is', null)
    .executeTakeFirst();
}

async function readStatusName(tx: TenantTx, orgId: string, statusId: string): Promise<string | undefined> {
  const row = await tx
    .selectFrom('workflow_statuses')
    .select('name')
    .where('org_id', '=', orgId)
    .where('id', '=', statusId)
    .executeTakeFirst();
  return row?.name;
}
