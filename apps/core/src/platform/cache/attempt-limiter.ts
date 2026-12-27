import type { Cache } from './cache.js';

export interface AttemptPolicy {
  /** Attempts allowed before delays begin. */
  free: number;
  /** First delay. It doubles with each further attempt, up to maxSeconds. */
  baseSeconds: number;
  maxSeconds: number;
  /** Everything is forgotten after this long without an attempt. */
  forgetSeconds: number;
}

/** Counts the attempt and decides in one step, so a burst of parallel guesses cannot slip through. */
const script = `
local now, free, base, max, forget = tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3]), tonumber(ARGV[4]), tonumber(ARGV[5])
local blocked = tonumber(redis.call('HGET', KEYS[1], 'until') or '0')
if blocked > now then return blocked - now end
local n = redis.call('HINCRBY', KEYS[1], 'n', 1)
local delay = 0
if n >= free then
  delay = math.floor(math.min(base * 2 ^ math.min(n - free, 30), max))
  redis.call('HSET', KEYS[1], 'until', now + delay)
end
redis.call('PEXPIRE', KEYS[1], math.max(forget, delay))
return 0`;

/**
 * Slows down guessing with growing delays instead of locking accounts, which would let anyone lock out
 * anyone. Unlike general rate limits it keeps working without Redis: each process then counts by itself,
 * more strictly.
 */
export class AttemptLimiter {
  readonly #local = new Map<string, { n: number; until: number; forget: number }>();

  constructor(private readonly cache: Cache) {}

  /** Returns 0 if the attempt may go ahead, or the seconds to wait. */
  async attempt(key: string, policy: AttemptPolicy): Promise<number> {
    const now = Date.now();
    const { free, baseSeconds, maxSeconds, forgetSeconds } = policy;
    let waitMs: number;
    try {
      waitMs = Number(
        await this.cache.redis.eval(
          script,
          1,
          `attempts:${key}`,
          now,
          free,
          baseSeconds * 1000,
          maxSeconds * 1000,
          forgetSeconds * 1000,
        ),
      );
    } catch {
      waitMs = this.attemptLocally(key, policy, now);
    }
    return Math.ceil(waitMs / 1000);
  }

  async reset(key: string): Promise<void> {
    this.#local.delete(key);
    await this.cache.redis.del(`attempts:${key}`).catch(() => undefined);
  }

  /** Takes back one attempt that turned out to be legitimate. */
  async refund(key: string): Promise<void> {
    const local = this.#local.get(key);
    if (local) local.n--;
    await this.cache.redis
      .eval(
        `if redis.call('EXISTS', KEYS[1]) == 1 then redis.call('HINCRBY', KEYS[1], 'n', -1) end`,
        1,
        `attempts:${key}`,
      )
      .catch(() => undefined);
  }

  private attemptLocally(key: string, policy: AttemptPolicy, now: number): number {
    if (this.#local.size > 10_000) {
      for (const [other, { forget }] of this.#local) if (forget < now) this.#local.delete(other);
    }
    const known = this.#local.get(key);
    const entry = known && known.forget > now ? known : { n: 0, until: 0, forget: 0 };
    if (entry.until > now) return entry.until - now;
    entry.n++;
    const over = entry.n - Math.ceil(policy.free / 2);
    const delay = over < 0 ? 0 : Math.min(policy.baseSeconds * 2 ** over, policy.maxSeconds) * 1000;
    entry.until = now + delay;
    entry.forget = now + Math.max(policy.forgetSeconds * 1000, delay);
    this.#local.set(key, entry);
    return 0;
  }
}
