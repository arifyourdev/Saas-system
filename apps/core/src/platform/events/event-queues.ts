import type { OnApplicationShutdown } from '@nestjs/common';
import { Queue, type JobsOptions } from 'bullmq';
import type { Redis } from 'ioredis';

import type { DomainEvent, AnyConsumer } from './event.js';

export const queueName = (consumer: AnyConsumer): string => `events-${consumer.name}`;

const day = 24 * 60 * 60;
const jobOptions: JobsOptions = {
  attempts: 5,
  backoff: { type: 'exponential', delay: 1_000, jitter: 0.5 },
  removeOnComplete: true,
  // Exhausted jobs stay as dead letters until someone retries them or two weeks pass.
  removeOnFail: { age: 14 * day },
};

/** One queue per consumer, so a slow or failing consumer delays nobody else. */
export class EventQueues implements OnApplicationShutdown {
  readonly #queues: Map<AnyConsumer, Queue>;

  constructor(
    readonly consumers: readonly AnyConsumer[],
    private readonly redis: Redis,
    private readonly options: JobsOptions = jobOptions,
  ) {
    if (new Set(consumers.map((c) => c.name)).size !== consumers.length) {
      throw new Error('Two event consumers have the same name');
    }
    this.#queues = new Map(consumers.map((c) => [c, new Queue(queueName(c), { connection: redis })]));
    // The shared connection already logs its errors. Without a listener each queue would print them again.
    for (const queue of this.#queues.values()) queue.on('error', () => undefined);
  }

  /** Safe to repeat: while a job for the event exists, including a dead letter, adding it again does nothing. */
  async publish(consumer: AnyConsumer, events: DomainEvent[]): Promise<void> {
    const wanted = events.filter((event) => consumer.eventTypes.includes(event.type));
    if (wanted.length === 0) return;
    // BullMQ would wait for the connection, while the relay's transaction holds its rows locked.
    if (this.redis.status !== 'ready') throw new Error('Queue Redis is not connected');
    await this.#queues.get(consumer)?.addBulk(
      wanted.map((event) => ({
        name: event.type,
        data: event,
        opts: { ...this.options, jobId: event.id },
      })),
    );
  }

  async ping(): Promise<void> {
    await this.redis.ping();
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.all([...this.#queues.values()].map((queue) => queue.close()));
    this.redis.disconnect();
  }
}
