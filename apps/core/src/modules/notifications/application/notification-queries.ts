import { notificationTypes, type Notification, type NotificationType } from '@saas/contracts';
import { sql, type SqlBool } from 'kysely';
import { z } from 'zod';

import type { TenantTx } from '../../../platform/database/core-db.js';
import type { OrgAccess } from '../../../platform/http/access.js';
import { visibleProject } from '../../access/index.js';

/** What `core.notifications.data` holds. */
export const detailsSchema = z.object({
  commentId: z.uuid().optional(),
  fileId: z.uuid().optional(),
  status: z.string().optional(),
  dueDate: z.iso.date().optional(),
  plan: z.string().optional(),
  endsAt: z.iso.datetime().optional(),
  metric: z.enum(['storage_bytes', 'ai_credits_per_month']).optional(),
  conversationId: z.uuid().optional(),
});
export type Details = z.infer<typeof detailsSchema>;

/**
 * The IDs of someone's own notifications. Leaves out what they can no longer open, so losing access to a project also
 * takes away the titles in here.
 *
 * Reads nothing but the notifications, so PostgreSQL can walk through them from the newest and stop after one page.
 * Joined with their projects and tasks it read all of them each time, and sorted them afterwards. OFFSET 0 makes it look
 * up the tasks one by one. If it may choose, it reads all tasks of the organization for someone with many notifications.
 */
export const ownNotifications = (tx: TenantTx, access: OrgAccess) =>
  tx
    .selectFrom('notifications as n')
    .select('n.id')
    .where('n.org_id', '=', access.orgId)
    .where('n.recipient_user_id', '=', access.userId)
    // While a new release starts, the worker can already write types that this process does not know.
    .where('n.type', 'in', notificationTypes)
    .where(
      sql<SqlBool>`(n.project_id is null or n.project_id in (
          select p.id from core.projects p
          where p.org_id = ${access.orgId} and p.deleted_at is null and ${visibleProject(access)}))
        and (n.task_id is null or exists (
          select from core.tasks t where t.org_id = n.org_id and t.id = n.task_id and t.deleted_at is null offset 0))`,
    );

/** What a list shows about the picked notifications. Nothing in here checks access. */
export const selectNotifications = (
  tx: TenantTx,
  orgId: string,
  picked: ReturnType<typeof ownNotifications>,
) =>
  tx
    .selectFrom('notifications as n')
    .leftJoin('projects as p', (join) =>
      join.onRef('p.org_id', '=', 'n.org_id').onRef('p.id', '=', 'n.project_id'),
    )
    .leftJoin('tasks as t', (join) => join.onRef('t.org_id', '=', 'n.org_id').onRef('t.id', '=', 'n.task_id'))
    .leftJoin('identity.users as a', 'a.id', 'n.actor_user_id')
    .where('n.org_id', '=', orgId)
    .where('n.id', 'in', picked)
    .select(['n.id', 'n.type', 'n.data', 'n.created_at', 'n.read_at'])
    .select(['n.actor_user_id', 'a.display_name as actor_name'])
    .select(['n.project_id', 'p.key as project_key', 'p.name as project_name'])
    .select(['n.task_id', 't.number as task_number', 't.title as task_title']);

type NotificationRow = Awaited<ReturnType<ReturnType<typeof selectNotifications>['executeTakeFirstOrThrow']>>;

export function toNotification(row: NotificationRow): Notification {
  const details = detailsSchema.parse(row.data);
  return {
    id: row.id,
    type: row.type as NotificationType,
    at: row.created_at.toISOString(),
    readAt: row.read_at?.toISOString() ?? null,
    actor: row.actor_user_id ? { userId: row.actor_user_id, displayName: row.actor_name ?? '' } : null,
    project: row.project_id
      ? { id: row.project_id, key: row.project_key ?? '', name: row.project_name ?? '' }
      : null,
    task: row.task_id
      ? { id: row.task_id, key: `${row.project_key}-${row.task_number}`, title: row.task_title ?? '' }
      : null,
    commentId: details.commentId ?? null,
    fileId: details.fileId ?? null,
    status: details.status ?? null,
    dueDate: details.dueDate ?? null,
    plan: details.plan ?? null,
    endsAt: details.endsAt ?? null,
    metric: details.metric ?? null,
    conversationId: details.conversationId ?? null,
  };
}
