import type { OnApplicationShutdown } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { z } from 'zod';

import type { Logger } from '../logging/logger.js';
import { eventSchema, type DomainEvent } from './event.js';

export const liveChannel = 'live:events';
/** What travels on the channel. `gap` means that messages before this one were lost. */
export const liveMessageSchema = z.object({ events: z.array(eventSchema), gap: z.boolean() });

const retryMs = 1_000;

/**
 * Tells the realtime processes about events within milliseconds. Redis Pub/Sub keeps nothing, so a message can
 * be lost. That is acceptable because nobody relies on the content: after a loss, listeners are told that there
 * is a gap, and browsers read again. Work that must happen belongs in an event consumer.
 */
export class LiveFeed implements OnApplicationShutdown {
  #missed = false;
  #retry: NodeJS.Timeout | undefined;

  constructor(
    private readonly redis: Redis,
    /** Only these types are sent. Others may concern nobody who is connected. */
    private readonly eventTypes: ReadonlySet<string>,
    private readonly logger: Logger,
  ) {}

  /** Never throws, so that a problem here cannot hold up the queues. */
  async publish(all: DomainEvent[]): Promise<void> {
    const events = all.filter((event) => this.eventTypes.has(event.type));
    const gap = this.#missed;
    if (events.length === 0 && !gap) return;
    try {
      await this.redis.publish(liveChannel, JSON.stringify({ events, gap }));
      if (gap) this.#missed = false;
    } catch (err) {
      this.logger.warn({ err, events: events.length }, 'live updates could not be published');
      this.#missed = true;
      // The next event may be hours away, and until then open pages would show something old.
      this.#retry ??= setTimeout(() => {
        this.#retry = undefined;
        void this.publish([]);
      }, retryMs);
    }
  }

  onApplicationShutdown(): void {
    clearTimeout(this.#retry);
    this.redis.disconnect();
  }
}
