import type { OnApplicationBootstrap, OnModuleDestroy } from '@nestjs/common';
import { context, metrics, propagation, SpanKind, SpanStatusCode, trace } from '@opentelemetry/api';
import { DelayedError, UnrecoverableError, Worker, type Job } from 'bullmq';
import type { Redis } from 'ioredis';

import { workContext } from '../context/work-context.js';
import type { CoreDb, Tx } from '../database/core-db.js';
import { AppError } from '../errors/app-error.js';
import type { Logger } from '../logging/logger.js';
import { closeWorker } from '../queue/redis.js';
import { eventSchema, type DomainEvent, type AnyConsumer } from './event.js';
import { queueName, type EventQueues } from './event-queues.js';

const concurrency = 10;

/** Delivers queued events to their consumers. */
export class ConsumerRunner implements OnApplicationBootstrap, OnModuleDestroy {
  readonly #deadLetters = metrics.getMeter('saas').createCounter('events.dead_letters', {
    description: 'Events that failed every attempt and need a person',
  });
  #workers: Worker[] = [];

  constructor(
    private readonly db: CoreDb,
    private readonly queues: EventQueues,
    private readonly redis: Redis,
    private readonly logger: Logger,
    /** How often an event may be put off before it counts as failed. */
    private readonly maxDelays = 20,
  ) {}

  onApplicationBootstrap(): void {
    this.#workers = this.queues.consumers.map((consumer) => this.start(consumer));
  }

  async onModuleDestroy(): Promise<void> {
    await Promise.all(this.#workers.map((worker) => closeWorker(worker, this.redis)));
    this.redis.disconnect();
  }

  private start(consumer: AnyConsumer): Worker {
    const worker = new Worker(queueName(consumer), (job, token) => this.process(consumer, job, token), {
      connection: this.redis,
      concurrency,
    });
    worker.on('error', (err) => {
      this.logger.warn({ err, consumer: consumer.name }, 'event worker error');
    });
    worker.on('failed', (job, err) => {
      const details = { err, consumer: consumer.name, eventId: job?.id, eventType: job?.name };
      // finishedOn is set only when no attempt is left.
      if (!job?.finishedOn) {
        this.logger.warn(details, 'event failed, will retry');
        return;
      }
      this.#deadLetters.add(1, { consumer: consumer.name });
      this.logger.error(details, 'event moved to dead letters');
    });
    return worker;
  }

  private async process(consumer: AnyConsumer, job: Job, token?: string): Promise<void> {
    const parsed = eventSchema.safeParse(job.data);
    // Another attempt would read the same bytes, so do not make one.
    if (!parsed.success) throw new UnrecoverableError('Event does not match the expected format');
    const event = parsed.data;

    const parent = propagation.extract(context.active(), event.traceContext ?? {});
    const log = { jobId: event.id, ...(event.orgId && { orgId: event.orgId }) };
    await trace
      .getTracer('saas')
      .startActiveSpan(
        `${consumer.name} ${event.type}`,
        { kind: SpanKind.CONSUMER },
        parent,
        async (span) => {
          try {
            await workContext.run(log, () => deliverOnce(this.db, consumer, event));
          } catch (error) {
            // Another service asked us to slow down. That is not a failed attempt.
            const seconds = error instanceof AppError ? error.retryAfterSeconds : undefined;
            if (seconds && job.attemptsStarted <= this.maxDelays) {
              await job.moveToDelayed(Date.now() + seconds * 1000, token);
              throw new DelayedError();
            }
            span.recordException(error as Error);
            span.setStatus({ code: SpanStatusCode.ERROR });
            throw error;
          } finally {
            span.end();
          }
        },
      );
  }
}

/** Applies an event once, however often it is delivered. */
export async function deliverOnce(db: CoreDb, consumer: AnyConsumer, event: DomainEvent): Promise<void> {
  const inScope = <T>(work: (tx: Tx) => Promise<T>): Promise<T> =>
    event.orgId ? db.tenant({ orgId: event.orgId, userId: null }, work) : db.anonymous(work);
  /** Returns false if the event was recorded before. */
  const record = async (tx: Tx): Promise<boolean> => {
    const row = await tx
      .insertInto('processed_events')
      .values({ consumer: consumer.name, event_id: event.id, org_id: event.orgId })
      .onConflict((conflict) => conflict.doNothing())
      .returning('event_id')
      .executeTakeFirst();
    return row !== undefined;
  };

  if ('handle' in consumer) {
    await inScope(async (tx) => {
      if (await record(tx)) await consumer.handle(tx, event);
    });
    return;
  }
  const done = await inScope((tx) =>
    tx
      .selectFrom('processed_events')
      .select('event_id')
      .where('consumer', '=', consumer.name)
      .where('event_id', '=', event.id)
      .executeTakeFirst(),
  );
  if (done) return;
  await consumer.deliver(event);
  await inScope(record);
}
