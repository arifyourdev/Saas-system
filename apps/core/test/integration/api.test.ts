import { Body, Controller, Get, Module, Post } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { planListSchema, problemSchema } from '@saas/contracts';
import { beforeAll, describe, expect, test } from 'vitest';
import { z } from 'zod';

import { Endpoint } from '../../src/platform/http/endpoint.js';
import { Public } from '../../src/platform/http/access.js';
import { connectRedis } from '../../src/platform/queue/redis.js';
import { logger, startApi, urls } from './support.js';

const input = z.strictObject({ name: z.string().trim().min(1), tags: z.array(z.string()).optional() });
const output = z.object({ name: z.string() });

@Controller('probe')
class ProbeController {
  @Get('unmarked')
  unmarked(): string {
    return 'reached';
  }

  @Post()
  @Public()
  @Endpoint({ summary: 'Echo', response: output, status: 201 })
  echo(@Body({ schema: input }) body: z.infer<typeof input>): unknown {
    return { name: body.name, passwordHash: 'must not leave' };
  }
}

@Module({ controllers: [ProbeController] })
class ProbeModule {}

const start = (env: Record<string, string> = {}) =>
  startApi({ TRUSTED_PROXY_HOPS: '0', ...env }, [ProbeModule]);

let app: NestFastifyApplication;
beforeAll(async () => {
  app = await start();
});

const probe = (payload: string, type = 'application/json') =>
  app.inject({ method: 'POST', url: '/v1/probe', payload, headers: { 'content-type': type } });

test('lists plans in the shape the contract promises', async () => {
  const response = await app.inject('/v1/plans');
  expect(response.statusCode).toBe(200);
  const { data } = z.strictObject(planListSchema.shape).parse(response.json());
  expect(data.map((plan) => plan.key)).toEqual(['free', 'pro', 'enterprise']);
  expect(data[1]?.limits).toMatchObject({ projects: null, storageBytes: 107_374_182_400 });
});

test('a route is closed unless it is marked public', async () => {
  const response = await app.inject('/v1/probe/unmarked');
  expect(response.statusCode).toBe(401);
  expect(response.body).not.toContain('reached');
});

test('output is limited to the declared schema', async () => {
  const response = await probe('{"name":"  Ann "}');
  expect(response.statusCode).toBe(201);
  expect(response.json()).toEqual({ name: 'Ann' });
});

describe('errors', () => {
  test.each([
    ['unknown route', () => app.inject('/v1/nope'), 404, 'not_found'],
    ['no version', () => app.inject('/plans'), 404, 'not_found'],
    ['broken JSON', () => probe('{"name":'), 400, 'malformed_request'],
    ['wrong content type', () => probe('<a/>', 'application/xml'), 415, 'unsupported_media_type'],
    ['over 1 MB', () => probe(JSON.stringify({ name: 'x'.repeat(1_100_000) })), 413, 'payload_too_large'],
    ['invalid field', () => probe('{"name":" ","tags":[1]}'), 400, 'validation_failed'],
    ['unknown field', () => probe('{"name":"Ann","isAdmin":true}'), 400, 'validation_failed'],
  ])('%s', async (_name, send, status, code) => {
    const response = await send();
    expect(response.statusCode).toBe(status);
    expect(response.headers['content-type']).toContain('application/problem+json');
    const problem = problemSchema.parse(response.json());
    expect(problem).toMatchObject({ status, code, requestId: response.headers['x-request-id'] });
  });

  test('validation names each field', async () => {
    const { errors } = problemSchema.parse((await probe('{"name":" ","tags":[1]}')).json());
    expect(errors?.map((error) => error.path)).toEqual(['name', 'tags.0']);
  });
});

test('only listed origins may call from a browser', async () => {
  const allowed = async (origin: string) =>
    (await app.inject({ url: '/v1/plans', headers: { origin } })).headers['access-control-allow-origin'];
  expect(await allowed('https://app.example')).toBe('https://app.example');
  expect(await allowed('https://evil.example')).toBeUndefined();
});

/** Not flushall: other test files use this cache at the same time. */
const forgetLimits = async (cache: ReturnType<typeof connectRedis>) => {
  const keys = await cache.keys('rate:ip:*');
  if (keys.length > 0) await cache.del(keys);
};

describe('rate limit', () => {
  const statuses = async (
    target: NestFastifyApplication,
    url: string,
    headers: (i: number) => Record<string, string>,
  ) => {
    const seen: number[] = [];
    // An address of its own, because other test files count against the usual one.
    const remoteAddress = '192.0.2.77';
    for (let i = 0; i < 5; i++) {
      seen.push((await target.inject({ url, headers: headers(i), remoteAddress })).statusCode);
    }
    return seen;
  };
  const forged = (i: number) => ({ 'x-forwarded-for': `203.0.113.${i}` });

  test('cannot be avoided by forging the client address', async () => {
    const limited = await start({ RATE_LIMIT_PER_MINUTE: '3' });
    const cache = connectRedis(urls.cache, logger);
    await new Promise((resolve) => cache.once('ready', resolve));
    await forgetLimits(cache);
    expect(await statuses(limited, '/v1/plans', forged)).toEqual([200, 200, 200, 429, 429]);
    expect(await statuses(limited, '/health/live', forged)).toEqual([200, 200, 200, 200, 200]);

    // Behind one trusted proxy, the address that proxy adds is the client.
    await forgetLimits(cache);
    const proxied = await start({ RATE_LIMIT_PER_MINUTE: '3', TRUSTED_PROXY_HOPS: '1' });
    expect(await statuses(proxied, '/v1/plans', forged)).toEqual([200, 200, 200, 200, 200]);
    const spoofed = (i: number) => ({ 'x-forwarded-for': `198.51.100.${i}, 203.0.113.99` });
    expect(await statuses(proxied, '/v1/plans', spoofed)).toEqual([200, 200, 200, 429, 429]);
    await forgetLimits(cache);
    cache.disconnect();
  });
});

describe('when a dependency is down', () => {
  test('without the cache, requests still succeed', async () => {
    const degraded = await start({ REDIS_CACHE_URL: 'redis://127.0.0.1:1' });
    expect((await degraded.inject('/v1/plans')).statusCode).toBe(200);
    expect((await degraded.inject('/health/ready')).statusCode).toBe(200);
  });

  test('without the database, the process is alive but not ready', async () => {
    const down = await start({ DATABASE_URL_CORE: 'postgres://app_core:hunter2@127.0.0.1:1/saas' });
    expect((await down.inject('/health/live')).statusCode).toBe(200);
    const ready = await down.inject('/health/ready');
    expect(ready.statusCode).toBe(503);
    expect(ready.json()).toEqual({ status: 'unavailable', checks: { database: 'down' } });
    const plans = await down.inject('/v1/plans');
    expect(plans.json()).toMatchObject({ status: 503, code: 'unavailable' });
    expect(plans.body).not.toMatch(/hunter2|127\.0\.0\.1/);
  });
});
