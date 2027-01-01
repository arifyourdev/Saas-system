import { setTimeout as sleep } from 'node:timers/promises';

import type { OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { metrics } from '@opentelemetry/api';
import { sql, type Selectable } from 'kysely';

import type { SystemDb } from '../database/system-db.js';
import type { OutboxEvents } from '../database/schema.js';
import type { Logger } from '../logging/logger.js';
import type { DomainEvent } from './event.js';
import type { EventQueues } from './event-queues.js';
import type { LiveFeed } from './live-feed.js';

const batchSize = 100;
const idleDelayMs = 200;
const failureDelayMs = 2_000;

/** Moves committed events from the outbox to the queues. Several workers can run it at once. */
export class OutboxRelay implements OnApplicationBootstrap, OnModuleDestroy {
  readonly #stop = new AbortController();
  readonly #delay = metrics.getMeter('saas').createHistogram('outbox.publish.delay', {
    description: 'Time between saving an event and handing it to the queues',
    unit: 's',
  });
  #loop: Promise<void> = Promise.resolve();

  constructor(
    private readonly db: SystemDb,
    private readonly queues: EventQueues,
    private readonly live: LiveFeed,
    private readonly logger: Logger,
  ) {}

  onApplicationBootstrap(): void {
    this.#loop = this.run();
  }

  async onModuleDestroy(): Promise<void> {
    this.#stop.abort();
    await this.#loop;
  }

  private async run(): Promise<void> {
    while (!this.#stop.signal.aborted) {
      let delay = idleDelayMs;
      try {
        if ((await this.publishBatch()) === batchSize) delay = 0;
      } catch (err) {
        this.logger.error({ err }, 'outbox relay failed, events stay in the outbox');
        delay = failureDelayMs;
      }
      await sleep(delay, undefined, { signal: this.#stop.signal }).catch(() => undefined);
    }
  }

  /**
   * Sends first, then marks as published. A crash in between sends the events again, which consumers ignore.
   * The other order would lose them.
   */
  publishBatch(): Promise<number> {
    return this.db.transaction(async (tx) => {
      const rows = await tx
        .selectFrom('outbox_events')
        .selectAll()
        .where('published_at', 'is', null)
        .orderBy('created_at')
        .limit(batchSize)
        .forUpdate()
        .skipLocked()
        .execute();
      if (rows.length === 0) return 0;

      const events = rows.map(toEvent);
      await Promise.all(this.queues.consumers.map((consumer) => this.queues.publish(consumer, events)));
      // After the queues, or an outage there would repeat every live update once more with each attempt.
      await this.live.publish(events);
      await tx
        .updateTable('outbox_events')
        .set({ published_at: sql`clock_timestamp()` })
        .where(
          'id',
          'in',
          rows.map((row) => row.id),
        )
        .execute();

      for (const row of rows) this.#delay.record((Date.now() - row.created_at.getTime()) / 1000);
      return rows.length;
    });
  }

  /**
   * Repairs jobs that Redis lost. Queues again every event that was due in this period and that a consumer
   * has still not recorded five minutes later. Returns how many it looked at, dead letters included.
   */
  async republishUnprocessed(period: '15 minutes' | '1 day'): Promise<number> {
    let total = 0;
    for (const consumer of this.queues.consumers) {
      // What waits on purpose is not lost.
      const due = sql<Date>`now() - make_interval(secs => ${consumer.delaySeconds ?? 0})`;
      let after = '00000000-0000-0000-0000-000000000000';
      for (;;) {
        const rows = await this.db.transaction((tx) =>
          tx
            .selectFrom('outbox_events as e')
            .selectAll('e')
            .where('e.published_at', '>', sql<Date>`${due} - ${period}::interval`)
            .where('e.published_at', '<', sql<Date>`${due} - interval '5 minutes'`)
            .where('e.type', 'in', [...consumer.eventTypes])
            .where('e.id', '>', after)
            .where((eb) =>
              eb.not(
                eb.exists(
                  eb
                    .selectFrom('processed_events as p')
                    .select('p.event_id')
                    .where('p.consumer', '=', consumer.name)
                    .whereRef('p.event_id', '=', 'e.id'),
                ),
              ),
            )
            .orderBy('e.id')
            .limit(batchSize)
            .execute(),
        );
        const last = rows.at(-1);
        if (!last) break;
        await this.queues.publish(consumer, rows.map(toEvent));
        total += rows.length;
        after = last.id;
      }
    }
    return total;
  }
}

function toEvent(row: Selectable<OutboxEvents>): DomainEvent {
  return {
    id: row.id,
    type: row.type,
    orgId: row.org_id,
    aggregateId: row.aggregate_id,
    aggregateVersion: row.aggregate_version,
    payload: row.payload as DomainEvent['payload'],
    traceContext: row.trace_context as DomainEvent['traceContext'],
    occurredAt: row.created_at.toISOString(),
  };
}
