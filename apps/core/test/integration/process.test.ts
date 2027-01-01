import { spawn, type ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterAll, expect, test, vi } from 'vitest';

import { baseEnv, urls } from './support.js';

interface Span {
  name: string;
  traceId: string;
  attributes: { key: string }[];
}

// Runs the compiled program as production does. Tracing depends on load order, which only this can test.
const children: ChildProcess[] = [];
afterAll(() => {
  for (const child of children) child.kill('SIGKILL');
});

function start(entry: string, env: Record<string, string>): { child: ChildProcess; output: () => string } {
  const child = spawn(process.execPath, ['--import', './dist/instrumentation.js', `dist/${entry}.js`], {
    cwd: 'apps/core',
    env: { PATH: process.env['PATH'], NODE_ENV: 'production', ...env },
  });
  children.push(child);
  let text = '';
  for (const stream of [child.stdout, child.stderr])
    stream.on('data', (chunk: Buffer) => (text += chunk.toString()));
  return { child, output: () => text };
}

test('a request is traced from HTTP to the database under the ID the client receives', async () => {
  const spans: Span[] = [];
  const collector = createServer((request, response) => {
    let body = '';
    request.on('data', (chunk: Buffer) => (body += chunk.toString()));
    request.on('end', () => {
      if (request.url === '/v1/traces') {
        const { resourceSpans } = JSON.parse(body) as {
          resourceSpans: { scopeSpans: { spans: Span[] }[] }[];
        };
        spans.push(...resourceSpans.flatMap((r) => r.scopeSpans).flatMap((s) => s.spans));
      }
      response.end('{}');
    });
  }).listen(0, '127.0.0.1');
  await once(collector, 'listening');

  const { output } = start('main-api', {
    ...baseEnv,
    PORT: '3987',
    APP_VERSION: 'f00dfeed',
    OTEL_EXPORTER_OTLP_ENDPOINT: `http://127.0.0.1:${(collector.address() as AddressInfo).port}`,
    OTEL_BSP_SCHEDULE_DELAY: '100',
  });
  await vi.waitUntil(() => output().includes('api ready'), { timeout: 10_000 });
  // A release asks for this, to know that the new version answers and not the old one.
  const live: unknown = await (await fetch('http://127.0.0.1:3987/health/live')).json();
  expect(live).toEqual({ status: 'ok', version: 'f00dfeed' });
  expect(output()).toContain('"version":"f00dfeed"');

  const response = await fetch('http://127.0.0.1:3987/v1/plans');
  expect(response.status).toBe(200);
  const requestId = response.headers.get('x-request-id');

  const mine = () => spans.filter((span) => span.traceId === requestId);
  await vi.waitUntil(() => mine().some((span) => span.name.startsWith('GET')), { timeout: 5_000 });
  expect(mine().some((span) => span.name.startsWith('pg.query:SELECT'))).toBe(true);
  collector.close();
});

test('wrong configuration stops the program at once, without printing secrets', async () => {
  const { child, output } = start('main-worker', { DATABASE_URL_CORE: 'mysql://root:hunter2@db' });
  const [code] = (await once(child, 'exit')) as [number];
  expect(code).toBe(1);
  expect(output()).toContain('DATABASE_URL_CORE');
  expect(output()).not.toContain('hunter2');
});

// Windows has no SIGTERM. CI runs this on Linux.
test.skipIf(process.platform === 'win32').each(['main-api', 'main-worker', 'main-realtime'])(
  '%s stops cleanly when asked',
  async (entry) => {
    const { child, output } = start(entry, {
      ...baseEnv,
      PORT: '3988',
      WORKER_PORT: '3989',
      REALTIME_PORT: '3990',
      AUTH_KEYS_URL: 'http://127.0.0.1:3988/.well-known/jwks.json',
      DATABASE_URL_CORE: urls.core,
      DATABASE_URL_SYSTEM: urls.system,
      REDIS_CACHE_URL: urls.cache,
      REDIS_QUEUE_URL: urls.queue,
    });
    await vi.waitUntil(() => output().includes('ready'), { timeout: 10_000 });
    child.kill('SIGTERM');
    const [code] = (await once(child, 'exit')) as [number];
    expect(output()).toContain('stopped');
    expect(code).toBe(0);
  },
);
