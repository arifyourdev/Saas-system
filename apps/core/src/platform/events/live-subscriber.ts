import type { OnApplicationShutdown } from '@nestjs/common';
import type { Redis } from 'ioredis';

import type { Logger } from '../logging/logger.js';

const pingMs = 10_000;

/** Listens to Redis channels, and says when something may have been missed. */
export class LiveSubscriber implements OnApplicationShutdown {
  #listening = false;
  #ping: NodeJS.Timeout | undefined;

  /** Needs a connection of its own, which can do nothing else once it listens. */
  constructor(
    private readonly redis: Redis,
    private readonly logger: Logger,
  ) {}

  /** `onStart` runs whenever listening starts, also after a lost connection. Earlier messages are gone. */
  listen(channels: Record<string, (text: string) => void>, onStart: () => void): void {
    const start = async (): Promise<void> => {
      await this.redis.subscribe(...Object.keys(channels));
      this.#listening = true;
      onStart();
    };
    this.redis.on('ready', () => {
      start().catch((err: unknown) => {
        this.logger.warn({ err }, 'could not listen for live updates, connecting again');
        this.redis.disconnect(true);
      });
    });
    this.redis.on('close', () => {
      this.#listening = false;
    });
    this.redis.on('message', (channel: string, text: string) => channels[channel]?.(text));
    this.redis.connect().catch(() => undefined); // logged by the connection, which keeps trying
    // A listener never sends anything, so without this it would not notice for minutes that the other side is gone.
    this.#ping = setInterval(() => {
      if (!this.#listening) return;
      this.redis.ping().catch(() => {
        this.logger.warn('live updates stopped answering, connecting again');
        this.redis.disconnect(true);
      });
    }, pingMs);
  }

  /** For the health check. */
  requireListening(): Promise<void> {
    return this.#listening ? Promise.resolve() : Promise.reject(new Error('not listening for live updates'));
  }

  onApplicationShutdown(): void {
    clearInterval(this.#ping);
    this.redis.disconnect();
  }
}
