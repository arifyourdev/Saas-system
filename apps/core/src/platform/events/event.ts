import { context, propagation } from '@opentelemetry/api';
import { z } from 'zod';

import type { Transaction } from 'kysely';

import type { Tx } from '../database/core-db.js';
import type { IdentityTx } from '../database/identity-db.js';
import type { DB, Json } from '../database/schema.js';

export interface NewEvent {
  /** `<entity>.<past tense>`, such as `task.created`. */
  type: string;
  /** null only for events about a user rather than an organization. */
  orgId: string | null;
  aggregateId: string;
  /** Lets a consumer ignore an event older than what it has already applied. */
  aggregateVersion?: number;
  /** IDs and changed fields. Consumers read the rest, so events stay small and hold little personal data. */
  payload: Json;
}

/** Records events in the same transaction as the change they describe, so neither exists without the other. */
export async function appendEvent(tx: Tx | IdentityTx, ...events: NewEvent[]): Promise<void> {
  if (events.length === 0) return;
  const traceContext: Record<string, string> = {};
  propagation.inject(context.active(), traceContext);
  // Every role may add to the outbox, but they search schemas in a different order, so name it in full.
  await (tx as unknown as Transaction<Pick<DB, 'outbox_events'>>)
    .withSchema('core')
    .insertInto('outbox_events')
    .values(
      events.map((event) => ({
        type: event.type,
        org_id: event.orgId,
        aggregate_id: event.aggregateId,
        aggregate_version: event.aggregateVersion ?? null,
        payload: JSON.stringify(event.payload),
        trace_context: JSON.stringify(traceContext),
      })),
    )
    .execute();
}

/** What travels through the queue. Parsed on arrival, because an older release may have written it. */
export const eventSchema = z.object({
  id: z.uuid(),
  type: z.string(),
  orgId: z.uuid().nullable(),
  aggregateId: z.uuid(),
  aggregateVersion: z.number().int().nullable(),
  payload: z.json(),
  traceContext: z.record(z.string(), z.string()).nullable(),
  occurredAt: z.iso.datetime(),
});

export type DomainEvent = z.infer<typeof eventSchema>;

interface Consumer {
  /** Names the queue and the record of processed events. Renaming it makes every recent event run again. */
  readonly name: string;
  readonly eventTypes: readonly string[];
  /** Waits this long before the first attempt, for work that may turn out to be unnecessary. */
  readonly delaySeconds?: number;
}

/** Changes our own data. */
export interface EventConsumer extends Consumer {
  /** Takes effect exactly once: it shares a transaction with the record that the event was processed. */
  handle(tx: Tx, event: DomainEvent): Promise<void>;
}

/** Calls something outside the database, such as a mail server. */
export interface ExternalConsumer extends Consumer {
  /**
   * Runs outside any transaction, so nothing is locked while waiting. Can repeat if the process dies between
   * the call and the record. Pass event.id on as an idempotency key where the other side supports one.
   */
  deliver(event: DomainEvent): Promise<void>;
}

export type AnyConsumer = EventConsumer | ExternalConsumer;

export const EVENT_CONSUMERS = Symbol('EVENT_CONSUMERS');
