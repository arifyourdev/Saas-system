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
 * Someone's own notifications. Leaves out what they can no longer open, so losing access to a project also takes
 * away the titles in here.
 */
export const selectNotifications = (tx: TenantTx, access: OrgAccess) =>
  tx
    .selectFrom('notifications as n')
    .leftJoin('projects as p', (join) =>
      join.onRef('p.org_id', '=', 'n.org_id').onRef('p.id', '=', 'n.project_id'),
    )
    .leftJoin('tasks as t', (join) => join.onRef('t.org_id', '=', 'n.org_id').onRef('t.id', '=', 'n.task_id'))
    .leftJoin('identity.users as a', 'a.id', 'n.actor_user_id')
    .select(['n.id', 'n.type', 'n.data', 'n.created_at', 'n.read_at'])
    .select(['n.actor_user_id', 'a.display_name as actor_name'])
    .select(['n.project_id', 'p.key as project_key', 'p.name as project_name'])
    .select(['n.task_id', 't.number as task_number', 't.title as task_title'])
    .where('n.org_id', '=', access.orgId)
    .where('n.recipient_user_id', '=', access.userId)
    // While a new release starts, the worker can already write types that this process does not know.
    .where('n.type', 'in', notificationTypes)
    .where(
      sql<SqlBool>`(n.project_id is null or (p.deleted_at is null and ${visibleProject(access)}))
        and (n.task_id is null or t.deleted_at is null)`,
    );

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
