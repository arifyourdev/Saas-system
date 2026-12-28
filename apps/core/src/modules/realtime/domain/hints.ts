import type { Hint, HintType } from '@saas/contracts';
import { z } from 'zod';

import type { DomainEvent } from '../../../platform/events/event.js';
import { personalRoom, roomOf } from './rooms.js';

/** Things in a project, sent to those who joined it. */
const inProject = [
  ...(['task.created', 'task.updated', 'task.deleted'] as const),
  ...(['comment.created', 'comment.updated', 'comment.deleted'] as const),
  ...(['file.uploaded', 'file.ready', 'file.rejected', 'file.deleted'] as const),
  ...(['milestone.created', 'milestone.updated', 'milestone.deleted'] as const),
] satisfies HintType[];
/** Named after the project itself, which is their aggregate. */
const ofProject = ['workflow.changed', 'project.updated', 'project.deleted'] satisfies HintType[];
const ofOrganization = ['organization.updated', 'access.changed', 'labels.changed'] satisfies HintType[];
const personal = ['notification.created', 'notification.read', 'ai.run_changed'] satisfies HintType[];

/** After these, somebody may no longer see what they joined. */
export const accessEvents: readonly string[] = [
  'access.changed',
  'organization.updated',
  'organization.closed',
  'project.updated',
  'project.deleted',
];
export const sessionsRevoked = 'session.revoked';
/** Also sent when a project is created, but nobody can have joined that yet. */
const listChanges: readonly string[] = ['project.created', 'project.updated', 'project.deleted'];
const subscriptionChanged = 'subscription.changed';

/** Every event type that this module listens for. Others never leave the worker. */
export const liveEventTypes: readonly string[] = [
  ...new Set([
    ...[...inProject, ...ofProject, ...ofOrganization, ...personal],
    ...[...accessEvents, ...listChanges, sessionsRevoked, subscriptionChanged],
  ]),
];

/** The parts of an event that a hint may repeat. Everything else in it stays here. */
const payloadSchema = z.object({
  projectId: z.uuid().optional(),
  taskId: z.uuid().optional(),
  changed: z.array(z.string()).default([]),
  actorUserId: z.uuid().nullable().default(null),
  recipientUserId: z.uuid().optional(),
  inApp: z.boolean().default(true),
});

export interface Addressed {
  room: string;
  hint: Hint;
}

/** Decides who hears about an event, and what. Empty for events that concern nobody who is connected. */
export function toHints(event: DomainEvent): Addressed[] {
  const { orgId, aggregateId: id, type } = event;
  const payload = payloadSchema.safeParse(event.payload).data;
  if (!orgId || !payload) return [];
  const { projectId, taskId, changed, actorUserId, recipientUserId, inApp } = payload;
  const hint = (of: HintType, more: Partial<Hint> = {}): Hint => ({
    ...{ type: of, orgId, projectId: null, taskId: null, id: null, changed: [], actorUserId: null },
    version: event.aggregateVersion,
    ...more,
  });
  const is = <T extends HintType>(types: readonly T[]): T | undefined => types.find((one) => one === type);

  const found: Addressed[] = [];
  const thing = is(inProject);
  if (thing && projectId) {
    const about = { projectId, taskId: thing.startsWith('task.') ? id : (taskId ?? null) };
    found.push({
      room: roomOf({ orgId, projectId }),
      hint: hint(thing, { ...about, id, changed, actorUserId }),
    });
  }
  const project = is(ofProject);
  if (project) {
    found.push({
      room: roomOf({ orgId, projectId: id }),
      hint: hint(project, { projectId: id, id, actorUserId }),
    });
  }
  // Without the project's ID or who did it: not everyone in the organization may know that it exists.
  if (listChanges.includes(type)) {
    found.push({
      room: roomOf({ orgId, projectId: null }),
      hint: hint('projects.changed', { version: null }),
    });
  }
  if (type === subscriptionChanged) {
    found.push({
      room: roomOf({ orgId, projectId: null }),
      hint: hint('billing.changed', { version: null }),
    });
  }
  const organization = is(ofOrganization);
  if (organization) {
    found.push({
      room: roomOf({ orgId, projectId: null }),
      hint: hint(organization, { id, changed, actorUserId }),
    });
  }
  const own = is(personal);
  if (own && recipientUserId && inApp) {
    found.push({ room: personalRoom(orgId, recipientUserId), hint: hint(own, { id }) });
  }
  return found;
}

/** Two hints about the same thing within one moment become one. */
export function mergeHints(earlier: Hint, later: Hint): Hint {
  return {
    ...later,
    // Two workers can send in another order than the changes happened.
    version: later.version === null ? null : Math.max(earlier.version ?? 0, later.version),
    changed: [...new Set([...earlier.changed, ...later.changed])],
    // Browsers skip what they did themselves, so name someone only if they did all of it.
    actorUserId: earlier.actorUserId === later.actorUserId ? later.actorUserId : null,
  };
}
