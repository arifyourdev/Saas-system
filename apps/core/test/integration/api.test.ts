import { randomUUID } from 'node:crypto';

import { Body, Controller, Get, Module, Post } from '@nestjs/common';
import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { planListSchema, problemSchema } from '@saas/contracts';
import { beforeAll, describe, expect, test, vi } from 'vitest';
import { z } from 'zod';

import { workContext } from '../../src/platform/context/work-context.js';
import { Endpoint } from '../../src/platform/http/endpoint.js';
import { Public } from '../../src/platform/http/access.js';
import { connectRedis } from '../../src/platform/queue/redis.js';
import { logger, startApi, urls, webUrl } from './support.js';

const input = z.strictObject({ name: z.string().trim().min(1), tags: z.array(z.string()).optional() });
const output = z.object({ name: z.string() });
const slowWork = Promise.withResolvers<string>();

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

  @Get('slow')
  @Public()
  slow(): Promise<string> {
    return slowWork.promise;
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

describe('when there is too much to do', () => {
  const reports = `/v1/orgs/${randomUUID()}/audit-log`;
  const statuses = async (target: NestFastifyApplication, urls: string[]) =>
    (await Promise.all(urls.map((url) => target.inject(url)))).map((answer) => answer.statusCode);

  test('refuses what is too much at once with a time to come back, and recovers', async () => {
    const busy = await start({ MAX_REQUESTS_AT_ONCE: '2' });
    const answers = await Promise.all(
      Array.from({ length: 6 }, () => busy.inject({ url: '/v1/plans', headers: { origin: webUrl } })),
    );
    expect(answers.map((answer) => answer.statusCode)).toEqual([200, 200, 503, 503, 503, 503]);
    expect(answers[5]?.json()).toMatchObject({ code: 'unavailable', detail: expect.stringMatching(/busy/) });
    expect(Number(answers[5]?.headers['retry-after'])).toBeGreaterThan(0);
    // Without this a browser would report a network error.
    expect(answers[5]?.headers['access-control-allow-origin']).toBe(webUrl);
    expect(await statuses(busy, ['/v1/plans', '/v1/plans'])).toEqual([200, 200]);
  });

  test('lets one organization fill only a part of a server', async () => {
    const busy = await start({ MAX_REQUESTS_AT_ONCE: '5' });
    const [one, other] = [randomUUID(), randomUUID()].map((id) => `/v1/orgs/${id}/projects`) as [
      string,
      string,
    ];
    expect(await statuses(busy, [one, one, one, one, other])).toEqual([401, 401, 401, 503, 401]);
    expect(await statuses(busy, [one])).toEqual([401]);
  });

  test('refuses reports first and health checks never', async () => {
    const busy = await start({ MAX_REQUESTS_AT_ONCE: '2' });
    expect(await statuses(busy, [reports])).toEqual([401]);
    expect(await statuses(busy, ['/v1/plans', reports, '/v1/plans', '/health/live'])).toEqual([
      200, 503, 200, 200,
    ]);
  });

  test('gets its place back from clients that gave up, as soon as the work for them is done', async () => {
    const gone: object[] = [];
    const log = vi.spyOn(logger, 'info').mockImplementation((facts) => {
      const line = { ...workContext.getStore(), ...(facts as { status?: number }) };
      if (line.status === 499) gone.push(line);
    });
    const busy = await start({ MAX_REQUESTS_AT_ONCE: '1' });
    await busy.listen(0, '127.0.0.1');
    const giveUp = async (route: string, options?: RequestInit) => {
      const answer = fetch(`${await busy.getUrl()}${route}`, {
        ...options,
        signal: AbortSignal.timeout(200),
      });
      await expect(answer).rejects.toThrow(/timeout/);
      // The log tells when the server knows.
      await expect.poll(() => gone.pop()).toMatchObject({ route, requestId: expect.any(String) });
    };
    const isFree = () => expect.poll(() => statuses(busy, ['/v1/plans'])).toEqual([200]);

    const headers = { 'content-type': 'application/json' };
    const body = new ReadableStream({
      start: (rest) => {
        rest.enqueue(new TextEncoder().encode('{"name":'));
      },
    });
    await giveUp('/v1/probe', { method: 'POST', headers, body, duplex: 'half' });
    await isFree();
    await giveUp('/v1/probe/slow');
    expect(await statuses(busy, ['/v1/plans'])).toEqual([503]);
    slowWork.resolve('done');
    await isFree();
    log.mockRestore();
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
