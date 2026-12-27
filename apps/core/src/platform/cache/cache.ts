import type { Redis } from 'ioredis';

import type { Logger } from '../logging/logger.js';

/**
 * Redis for values that can be lost. Every failure reads as "not cached", so callers fall back to the
 * database and never see an error.
 */
export class Cache {
  constructor(
    readonly redis: Redis,
    private readonly logger: Logger,
  ) {}

  async get(key: string): Promise<string | null> {
    return await this.redis.get(key).catch(this.ignore(null));
  }

  async set(key: string, value: string, seconds: number): Promise<void> {
    await this.redis.set(key, value, 'EX', seconds).catch(this.ignore(null));
  }

  /** Keeps an existing value. Use it to fill the cache, so a slow reader cannot undo a newer write. */
  async setIfAbsent(key: string, value: string, seconds: number): Promise<void> {
    await this.redis.set(key, value, 'EX', seconds, 'NX').catch(this.ignore(null));
  }

  private ignore<T>(fallback: T): (err: unknown) => T {
    return (err) => {
      this.logger.debug({ err }, 'cache unavailable');
      return fallback;
    };
  }
}
