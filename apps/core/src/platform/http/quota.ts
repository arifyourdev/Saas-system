import { Inject, Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';

import { Cache } from '../cache/cache.js';
import { AppError } from '../errors/app-error.js';
import { LOGGER, type Logger } from '../logging/logger.js';

export const USER_REQUESTS_PER_MINUTE = Symbol('USER_REQUESTS_PER_MINUTE');

/** Implemented by the entitlements module. Null means unlimited. */
export abstract class OrgQuota {
  abstract requestsPerMinute(orgId: string): Promise<number | null>;
}

/**
 * Sliding window: counts this minute plus the part of the previous one that is less than 60 seconds ago. Plain
 * per-minute counters would allow twice the limit around the turn of a minute. All limits are checked before
 * any is counted, so a person held back by one does not use up the other.
 * KEYS: current and previous counter for each limit. Uses Redis time, so servers need not agree on the clock.
 */
const script = `
local time = redis.call('TIME')
local minute, second = math.floor(time[1] / 60), (time[1] % 60) + time[2] / 1000000
local left, wait = {}, 0
for i, base in ipairs(KEYS) do
  local limit = tonumber(ARGV[i])
  local now = tonumber(redis.call('GET', base .. ':' .. minute) or '0')
  local before = tonumber(redis.call('GET', base .. ':' .. (minute - 1)) or '0')
  local used = now + before * (60 - second) / 60
  left[i] = math.max(0, math.floor(limit - used - 1))
  if used + 1 > limit then
    local needed = 60 - second
    if now < limit and before > 0 then needed = 60 * (1 - (limit - 1 - now) / before) - second end
    wait = math.max(wait, math.ceil(needed), 1)
  end
end
if wait == 0 then
  for _, base in ipairs(KEYS) do
    redis.call('INCR', base .. ':' .. minute)
    redis.call('EXPIRE', base .. ':' .. minute, 120)
  end
end
return {wait, unpack(left)}`;

/**
 * Keeps one person or one organization from using up capacity that others need. Runs after the access check,
 * so nobody can spend the allowance of an organization they do not belong to. Without Redis it lets requests
 * through: a cache outage should not become an API outage.
 */
@Injectable()
export class QuotaGuard implements CanActivate {
  constructor(
    private readonly cache: Cache,
    private readonly orgQuota: OrgQuota,
    @Inject(USER_REQUESTS_PER_MINUTE) private readonly perUser: number,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const http = context.switchToHttp();
    const { principal, access } = http.getRequest<FastifyRequest>();
    if (!principal || this.cache.redis.status !== 'ready') return true;

    const limits = [{ key: `user:${principal.userId}:requests`, max: this.perUser, who: 'You have' }];
    const orgMax = access && (await this.orgQuota.requestsPerMinute(access.orgId));
    if (access && typeof orgMax === 'number') {
      limits.push({ key: `org:${access.orgId}:requests`, max: orgMax, who: 'Your organization has' });
    }

    let answer: number[];
    try {
      const keys = limits.map(({ key }) => key);
      const maxima = limits.map(({ max }) => max);
      answer = (await this.cache.redis.eval(script, keys.length, ...keys, ...maxima)) as number[];
    } catch (err) {
      this.logger.warn({ err }, 'request quotas are off');
      return true;
    }
    const [wait = 0, ...left] = answer;
    // Report the limit that will be reached first.
    const tightest = left.indexOf(Math.min(...left));
    const { max, who } = limits[tightest] ?? { max: this.perUser, who: 'You have' };
    void http
      .getResponse<FastifyReply>()
      .header('x-ratelimit-limit', max)
      .header('x-ratelimit-remaining', left[tightest] ?? 0)
      .header('x-ratelimit-reset', wait || 60);
    if (wait > 0) {
      throw new AppError('rate_limited', `${who} reached ${max} requests per minute`, undefined, wait);
    }
    return true;
  }
}
