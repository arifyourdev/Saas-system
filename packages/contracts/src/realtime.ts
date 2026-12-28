import { z } from 'zod';

import { problemCodes } from './problem.js';

/**
 * Live updates over Socket.IO, WebSocket transport only. The server says that something changed, never what it
 * looks like now: read that through the REST API, which decides what you may see.
 *
 * Connect with `io(url, { path: realtimePath, transports: ['websocket'], auth: { token: <access token> } })`.
 * Refused connections give a `connect_error` whose `data` is a ConnectionProblem.
 */
export const realtimePath = '/realtime';
export const handshakeSchema = z.object({ token: z.string().min(1).max(4_096) });

/** An organization, or one project in it. */
export const placeSchema = z.strictObject({ orgId: z.uuid(), projectId: z.uuid().nullable().default(null) });
export type Place = z.output<typeof placeSchema>;

/** What you have open, for others in the project to see. null when you look away. */
export const lookSchema = z
  .strictObject({ orgId: z.uuid(), projectId: z.uuid(), taskId: z.uuid().nullable().default(null) })
  .nullable();
export type Look = z.output<typeof lookSchema>;

export const hintTypes = [
  // For everyone who joined the project.
  'task.created',
  'task.updated',
  'task.deleted',
  'comment.created',
  'comment.updated',
  'comment.deleted',
  'file.uploaded',
  'file.ready',
  'file.rejected',
  'file.deleted',
  'milestone.created',
  'milestone.updated',
  'milestone.deleted',
  'workflow.changed',
  'project.updated',
  'project.deleted',
  // For everyone who joined the organization.
  'organization.updated',
  /** Read your permissions again, and lists of members, teams, roles and projects. */
  'access.changed',
  'labels.changed',
  /** Some project was created, renamed or deleted. Does not say which, because it may be hidden from you. */
  'projects.changed',
  /** The plan or its limits. Says no more, because not everyone may see billing. */
  'billing.changed',
  // For you, once you joined the organization.
  'notification.created',
  'notification.read',
  /** A run of the assistant has a new status. `id` is the run. */
  'ai.run_changed',
] as const;
export type HintType = (typeof hintTypes)[number];

export const hintSchema = z.object({
  type: z.enum(hintTypes),
  orgId: z.uuid(),
  projectId: z.uuid().nullable(),
  taskId: z.uuid().nullable(),
  /** The task, comment, file or other thing that changed. */
  id: z.uuid().nullable(),
  /** Its new version, where it has one. Ignore the hint if you already show this version or a later one. */
  version: z.number().int().nullable(),
  /** Names of the changed fields, where known. */
  changed: z.array(z.string()),
  actorUserId: z.uuid().nullable(),
});
export type Hint = z.infer<typeof hintSchema>;

/**
 * Something may have been missed. Read what is on the screen again: everything, or only one place. Wait a random
 * time up to `withinMs` first, because everyone else gets this at the same moment.
 */
export const resyncSchema = z.object({ place: placeSchema.nullable(), withinMs: z.number().int() });
export type Resync = z.infer<typeof resyncSchema>;

/** At most 100 entries. Someone with two tabs can be in the list twice, with different tasks. */
export const presenceSchema = z.object({
  projectId: z.uuid(),
  people: z.array(z.object({ userId: z.uuid(), taskId: z.uuid().nullable() })),
  /** How many entries there are in all. */
  total: z.number().int(),
});
export type Presence = z.infer<typeof presenceSchema>;

export const connectionProblemSchema = z.object({ code: z.enum(problemCodes) });
export type ConnectionProblem = z.infer<typeof connectionProblemSchema>;
export type Answer = { ok: true } | { ok: false; code: ConnectionProblem['code'] };

export interface ServerEvents {
  /** Up to 100 at a time, the oldest first. */
  hints: (hints: Hint[]) => void;
  resync: (resync: Resync) => void;
  /** You lost access to this place, and get nothing about it any more. */
  left: (place: Place) => void;
  presence: (presence: Presence) => void;
  /** Your session ended. The connection closes; sign in before opening another. */
  ended: () => void;
}

export interface ClientEvents {
  join: (place: z.input<typeof placeSchema>, answer: (answer: Answer) => void) => void;
  leave: (place: z.input<typeof placeSchema>, answer: (answer: Answer) => void) => void;
  look: (look: z.input<typeof lookSchema>, answer: (answer: Answer) => void) => void;
}
