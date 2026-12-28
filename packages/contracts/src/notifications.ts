import { z } from 'zod';

import { pageQuerySchema } from './pagination.js';
import { personSchema } from './projects.js';

/** What people are told about, and how, unless they choose otherwise. */
export const notificationDefaults = {
  /** You were given a task. */
  'task.assigned': { inApp: true, email: true },
  /** An open task of yours is due tomorrow. */
  'task.due_soon': { inApp: true, email: true },
  /** A task you watch moved to another status. Frequent, so not by email. */
  'task.status_changed': { inApp: true, email: false },
  /** Someone named you in a comment. */
  'comment.mentioned': { inApp: true, email: true },
  /** A comment on a task you watch. */
  'comment.created': { inApp: true, email: true },
  /** You were added to a project. */
  'project.added': { inApp: true, email: true },
  /** A file you uploaded did not pass the scan. */
  'file.rejected': { inApp: true, email: false },
  /** For those who manage billing: a payment did not go through, and will be tried again. */
  'billing.payment_failed': { inApp: true, email: true },
  /** For those who manage billing: a few days are left of the free trial. */
  'billing.trial_ending': { inApp: true, email: true },
  /** For those who manage billing: the paid plan is over and the Free limits apply. */
  'billing.plan_ended': { inApp: true, email: true },
  /** For those who can see billing: 80% of the storage or AI credits is used. */
  'usage.warned': { inApp: true, email: true },
  /** The assistant suggested changes, and you have not decided about them. */
  'ai.proposal_waiting': { inApp: true, email: false },
} as const;
export type NotificationType = keyof typeof notificationDefaults;
export const notificationTypes = Object.keys(notificationDefaults) as [
  NotificationType,
  ...NotificationType[],
];
export const notificationTypeSchema = z.enum(notificationTypes);

export const notificationSchema = z
  .object({
    id: z.uuid(),
    type: notificationTypeSchema,
    at: z.iso.datetime(),
    readAt: z.iso.datetime().nullable(),
    /** Who caused it. null when the system did. */
    actor: personSchema.nullable(),
    project: z.object({ id: z.uuid(), key: z.string(), name: z.string() }).nullable(),
    task: z.object({ id: z.uuid(), key: z.string(), title: z.string() }).nullable(),
    commentId: z.uuid().nullable(),
    fileId: z.uuid().nullable(),
    /** The status a task moved to, by the name it had then. */
    status: z.string().nullable(),
    /** The day a task is due. */
    dueDate: z.iso.date().nullable(),
    /** The plan that a billing notification is about, by its name. */
    plan: z.string().nullable(),
    /** When the trial ends. */
    endsAt: z.iso.datetime().nullable(),
    /** Which limit is nearly reached. */
    metric: z.enum(['storage_bytes', 'ai_credits_per_month']).nullable(),
    /** The conversation with the assistant that waits for you. */
    conversationId: z.uuid().nullable(),
  })
  .meta({ id: 'Notification' });
export type Notification = z.infer<typeof notificationSchema>;
export const notificationListSchema = z
  .object({ data: z.array(notificationSchema), nextCursor: z.string().nullable() })
  .meta({ id: 'NotificationList' });

export const notificationQuerySchema = pageQuerySchema.extend({ unread: z.stringbool().default(false) });
export type NotificationQuery = z.infer<typeof notificationQuerySchema>;

/** Counting stops here. Show it as "99+". */
export const maxUnreadCount = 100;
export const unreadCountSchema = z
  .object({ count: z.number().int().min(0).max(maxUnreadCount) })
  .meta({ id: 'UnreadCount' });

/** The newest one on the screen, so that one arriving meanwhile stays unread. */
export const readAllSchema = z.strictObject({ upTo: z.uuid() });
export type ReadAll = z.infer<typeof readAllSchema>;

const channels = { inApp: z.boolean(), email: z.boolean() };
export const setPreferenceSchema = z.strictObject(channels);
export type SetPreference = z.infer<typeof setPreferenceSchema>;
export const preferenceSchema = z
  .object({ type: notificationTypeSchema, ...channels })
  .meta({ id: 'NotificationPreference' });
export type Preference = z.infer<typeof preferenceSchema>;
export const preferenceListSchema = z
  .object({ data: z.array(preferenceSchema) })
  .meta({ id: 'NotificationPreferenceList' });
