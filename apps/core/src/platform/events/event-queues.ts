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

/** How long an organization's line is counted before it starts at one again. */
const lineSeconds = 60;
const lastPlace = 2_097_152; // the lowest priority that BullMQ knows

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
    const places = await this.takePlaces(consumer, wanted);
    await this.#queues.get(consumer)?.addBulk(
      wanted.map((event, index) => ({
        name: event.type,
        data: event,
        opts: {
          ...this.options,
          jobId: event.id,
          delay: (consumer.delaySeconds ?? 0) * 1000,
          priority: places[index] ?? lastPlace,
        },
      })),
    );
  }

  /**
   * Gives each event its place in the line of its own organization, and that place is its priority. The first
   * event of one organization then goes before the second of another, even if that one has thousands waiting.
   */
  private async takePlaces(consumer: AnyConsumer, events: DomainEvent[]): Promise<number[]> {
    const lines = events.map(({ orgId }) => `line:${consumer.name}:${orgId ?? 'none'}`);
    const commands = this.redis.pipeline();
    for (const line of lines) commands.incr(line).expire(line, lineSeconds, 'NX');
    const results = (await commands.exec()) ?? [];
    return lines.map((_line, index) => {
      const [error, place] = results[index * 2] ?? [];
      if (error) throw error;
      return Math.min(Number(place), lastPlace);
    });
  }

  async ping(): Promise<void> {
    await this.redis.ping();
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.all([...this.#queues.values()].map((queue) => queue.close()));
    this.redis.disconnect();
  }
}
