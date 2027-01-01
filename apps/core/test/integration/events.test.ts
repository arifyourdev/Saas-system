import { randomUUID } from 'node:crypto';

import { trace } from '@opentelemetry/api';
import { NodeSDK, type NodeSDKConfiguration } from '@opentelemetry/sdk-node';
import { Queue } from 'bullmq';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';

import type { Tx } from '../../src/platform/database/core-db.js';
import { SystemDb } from '../../src/platform/database/system-db.js';
import { ConsumerRunner } from '../../src/platform/events/consumer-runner.js';
import { appendEvent, type DomainEvent, type EventConsumer } from '../../src/platform/events/event.js';
import { EventQueues, queueName } from '../../src/platform/events/event-queues.js';
import { LiveFeed, liveChannel, liveMessageSchema } from '../../src/platform/events/live-feed.js';
import { OutboxRelay } from '../../src/platform/events/outbox-relay.js';
import { AppError } from '../../src/platform/errors/app-error.js';
import { Maintenance } from '../../src/platform/maintenance/maintenance.js';
import { connectBlockingRedis, connectRedis } from '../../src/platform/queue/redis.js';
import { admin, count, createOrg, logger, openCoreDb, openLine, startWorker, urls } from './support.js';

type ReadableSpan = Parameters<NonNullable<NodeSDKConfiguration['traceExporter']>['export']>[0][number];

/** Its effect is a label without a unique name per event, so a second run would be visible as a second row. */
class Recorder implements EventConsumer {
  readonly name = 'test-recorder';
  readonly eventTypes = ['test.recorded', 'test.poison', 'test.busy'];
  failuresLeft = 0;
  busyFor = 0;

  async handle(tx: Tx, event: DomainEvent): Promise<void> {
    if (!event.orgId) return;
    await tx
      .insertInto('labels')
      .values({
        org_id: event.orgId,
        name: `${event.aggregateId}/${randomUUID().slice(0, 8)}`,
        color: '#112233',
      })
      .execute();
    // After the write, so these tests also show that a failed attempt leaves nothing behind.
    if (event.type === 'test.busy' && this.busyFor-- > 0) {
      throw new AppError('unavailable', 'Too many requests', undefined, 1);
    }
    if (event.type === 'test.poison' || this.failuresLeft-- > 0) throw new Error('consumer failed');
  }
}

const recorder = new Recorder();
const db = openCoreDb();
const systemDb = new SystemDb({ url: urls.system, size: 5, logger });
const redis = connectRedis(urls.queue, logger);
const queues = new EventQueues([recorder], redis, {
  attempts: 3,
  backoff: { type: 'fixed', delay: 20 },
  removeOnComplete: true,
});
const cacheRedis = connectRedis(urls.cache, logger);
const live = new LiveFeed(cacheRedis, new Set(['test.recorded']), logger);
const relay = new OutboxRelay(systemDb, queues, live, logger);
const runner = new ConsumerRunner(db, queues, connectBlockingRedis(urls.queue, logger), logger, 4);
const inspector = new Queue(queueName(recorder), { connection: connectBlockingRedis(urls.queue, logger) });
let org: string;

beforeAll(async () => {
  // With KEEP_TEST_ENV, an earlier run left events that no consumer here will ever record, and failed jobs.
  await admin.query(`DELETE FROM core.outbox_events WHERE type LIKE 'test.%'`);
  org = await createOrg();
  await vi.waitUntil(() => redis.status === 'ready');
  await inspector.obliterate({ force: true });
  runner.onApplicationBootstrap();
});

afterAll(async () => {
  await runner.onModuleDestroy();
  await inspector.close();
  await queues.onApplicationShutdown();
  live.onApplicationShutdown();
  await systemDb.onApplicationShutdown();
});

async function emit(type = 'test.recorded', orgId: string | null = org): Promise<string> {
  const aggregateId = randomUUID();
  const event = { type, orgId, aggregateId, payload: {} };
  await (orgId
    ? db.tenant({ orgId, userId: null }, (tx) => appendEvent(tx, event))
    : db.anonymous((tx) => appendEvent(tx, event)));
  return aggregateId;
}

const eventId = async (aggregateId: string): Promise<string> => {
  const { rows } = await admin.query<{ id: string }>(
    'SELECT id FROM core.outbox_events WHERE aggregate_id = $1',
    [aggregateId],
  );
  return rows[0]?.id ?? '';
};
const processed = async (aggregateId: string) =>
  count('core.processed_events WHERE event_id = $1', [await eventId(aggregateId)]);
const effects = (aggregateId: string) => count('core.labels WHERE name LIKE $1', [`${aggregateId}/%`]);
const settled = (aggregateId: string) =>
  vi.waitUntil(async () => (await processed(aggregateId)) === 1, { timeout: 5_000, interval: 25 });
const quiet = () =>
  vi.waitUntil(
    async () => (await inspector.getJobCountByTypes('waiting', 'prioritized', 'active', 'delayed')) === 0,
  );

test('an event reaches its consumer once', async () => {
  const id = await emit();
  await relay.publishBatch();
  await settled(id);
  expect(await effects(id)).toBe(1);
});

test('an event without an organization is delivered too', async () => {
  const id = await emit('test.recorded', null);
  await relay.publishBatch();
  await settled(id);
});

test('the consumer continues the trace of the request that caused the event', async () => {
  const spans: ReadableSpan[] = [];
  const sdk = new NodeSDK({
    instrumentations: [],
    traceExporter: {
      export: (batch: ReadableSpan[], done: (result: { code: number }) => void) => {
        spans.push(...batch);
        done({ code: 0 });
      },
      shutdown: () => Promise.resolve(),
    },
  });
  sdk.start();
  const traceId = await trace.getTracer('test').startActiveSpan('request', async (span) => {
    const id = await emit();
    span.end();
    await relay.publishBatch();
    await settled(id);
    return span.spanContext().traceId;
  });
  await quiet();
  await sdk.shutdown();
  const consumed = spans.find((span) => span.name === 'test-recorder test.recorded');
  expect(consumed?.spanContext().traceId).toBe(traceId);
});

test('a relay that dies after queueing causes a second delivery but no second effect', async () => {
  const id = await emit();
  await relay.publishBatch();
  await settled(id);
  // The state such a crash leaves: queued, processed, but never marked as published.
  await admin.query('UPDATE core.outbox_events SET published_at = NULL WHERE aggregate_id = $1', [id]);
  expect(await relay.publishBatch()).toBe(1);
  await quiet();
  expect(await effects(id)).toBe(1);
});

test('relays running side by side each take different events', async () => {
  const ids = await Promise.all(Array.from({ length: 150 }, () => emit()));
  const taken = await Promise.all([
    relay.publishBatch(),
    relay.publishBatch(),
    relay.publishBatch(),
    relay.publishBatch(),
  ]);
  expect(taken.reduce((a, b) => a + b)).toBeGreaterThanOrEqual(100);
  while ((await relay.publishBatch()) > 0);
  await Promise.all(ids.map(settled));
  expect(await count('core.labels WHERE split_part(name, $2, 1) = ANY($1)', [ids, '/'])).toBe(150);
});

test('a failed attempt is undone and tried again', async () => {
  recorder.failuresLeft = 2;
  const id = await emit();
  await relay.publishBatch();
  await settled(id);
  expect(await effects(id)).toBe(1);
});

test('an event is put off when another service asks for it, which costs no attempt', async () => {
  recorder.busyFor = 3; // which would be all attempts
  const id = await emit('test.busy');
  await relay.publishBatch();
  await vi.waitUntil(async () => (await processed(id)) === 1, { timeout: 15_000, interval: 50 });
  expect(await effects(id)).toBe(1);
});

test('an event that is always refused fails in the end, and delays no other', async () => {
  recorder.busyFor = Infinity;
  const busy = await emit('test.busy');
  const other = await emit();
  await relay.publishBatch();
  await settled(other);
  await vi.waitUntil(async () => (await inspector.getJob(await eventId(busy)))?.finishedOn, {
    ...{ timeout: 15_000, interval: 50 },
  });
  expect(await effects(busy)).toBe(0);
});

test('live updates are sent along, but only for types that somebody listens for', async () => {
  const listener = connectRedis(urls.cache, logger);
  await vi.waitUntil(() => listener.status === 'ready');
  const heard: string[] = [];
  listener.on('message', (_channel: string, text: string) => {
    heard.push(...liveMessageSchema.parse(JSON.parse(text)).events.map((event) => event.aggregateId));
  });
  await listener.subscribe(liveChannel);
  const [ignored, wanted] = [await emit('test.other'), await emit()];
  await relay.publishBatch();
  await vi.waitUntil(() => heard.includes(wanted), { timeout: 2_000 });
  expect(heard).not.toContain(ignored);
  await settled(wanted);
  listener.disconnect();
});

test('a consumer can ask for a delay, and is not called before', async () => {
  const slow = Object.assign(new Recorder(), { name: 'test-slow', delaySeconds: 60 });
  const own = new EventQueues([slow], connectRedis(urls.queue, logger));
  const waiting = new Queue(queueName(slow), { connection: connectBlockingRedis(urls.queue, logger) });
  const event = (id: string): DomainEvent => ({
    ...{ id, type: 'test.recorded', orgId: org, aggregateId: id, aggregateVersion: null },
    ...{ payload: {}, traceContext: null, occurredAt: new Date().toISOString() },
  });
  const id = randomUUID();
  await vi.waitUntil(() => own.ping().then(...[() => true, () => false]));
  await own.publish(slow, [event(id)]);
  expect(await waiting.getJobState(id)).toBe('delayed');
  await own.publish(slow, [event(id)]); // the check for lost events, meanwhile
  expect(await waiting.getJobCounts('delayed', 'prioritized')).toEqual({ delayed: 1, prioritized: 0 });
  await waiting.obliterate({ force: true });
  await waiting.close();
  await own.onApplicationShutdown();
});

test('an organization with much to do does not hold up the others', async () => {
  const handled: string[] = [];
  const fair: EventConsumer = {
    ...{ name: 'test-fair', eventTypes: ['test.recorded'] },
    handle: (_tx, event) => {
      handled.push(event.orgId ?? '');
      return Promise.resolve();
    },
  };
  const own = new EventQueues([fair], connectRedis(urls.queue, logger));
  await vi.waitUntil(() => own.ping().then(...[() => true, () => false]));
  const events = (orgId: string, n: number): DomainEvent[] =>
    Array.from({ length: n }, () => ({
      ...{
        id: randomUUID(),
        type: 'test.recorded',
        orgId,
        aggregateId: randomUUID(),
        aggregateVersion: null,
      },
      ...{ payload: {}, traceContext: null, occurredAt: new Date().toISOString() },
    }));
  const [busy, small] = [await createOrg(), await createOrg()];
  await own.publish(fair, events(busy, 100));
  await own.publish(fair, events(busy, 100));
  await own.publish(fair, events(small, 2));
  const worker = new ConsumerRunner(db, own, connectBlockingRedis(urls.queue, logger), logger);
  worker.onApplicationBootstrap();
  await vi.waitUntil(() => handled.length === 202, { timeout: 10_000 });
  // Ten run at a time, so exact places differ a little.
  expect(handled.lastIndexOf(small)).toBeLessThan(30);
  await worker.onModuleDestroy();
  await own.onApplicationShutdown();
});

test('an event that always fails is kept as a dead letter and can be replayed', async () => {
  const id = await emit('test.poison');
  await relay.publishBatch();
  const jobId = await eventId(id);
  await vi.waitUntil(async () => (await inspector.getJobState(jobId)) === 'failed', { timeout: 5_000 });
  expect(await effects(id)).toBe(0);
  const job = await inspector.getJob(jobId);
  expect(job?.attemptsMade).toBe(3);
  await job?.updateData({ ...(job.data as DomainEvent), type: 'test.recorded' }); // stands in for fixing the bug
  await job?.retry();
  await settled(id);
  expect(await effects(id)).toBe(1);
});

test('events wait in the outbox while Redis is down', async () => {
  const id = await emit();
  const offline = new OutboxRelay(
    systemDb,
    new EventQueues([recorder], connectRedis('redis://127.0.0.1:1', logger)),
    live,
    logger,
  );
  await expect(offline.publishBatch()).rejects.toThrow();
  expect(await count('core.outbox_events WHERE aggregate_id = $1 AND published_at IS NULL', [id])).toBe(1);
  await relay.publishBatch();
  await settled(id);
});

test('the queues do not wait for live updates, which may be down', async () => {
  const offline = new LiveFeed(
    connectRedis('redis://127.0.0.1:1', logger),
    new Set(['test.recorded']),
    logger,
  );
  const id = await emit();
  expect(await new OutboxRelay(systemDb, queues, offline, logger).publishBatch()).toBe(1);
  offline.onApplicationShutdown();
  await settled(id);
});

test('a Redis that disappears without a word is given up after a while, and its successor is found', async () => {
  const line = await openLine(urls.cache);
  const own = connectRedis(line.url, logger);
  const ask = () => own.ping().catch((error: unknown) => String(error));
  await expect.poll(ask).toBe('PONG');
  line.goSilent();
  expect(await ask()).toMatch(/timed out|timeout/);
  await expect.poll(ask, { timeout: 5_000 }).toBe('PONG');
  own.disconnect();
});

test('a worker starts and reports not ready while Redis is down', async () => {
  const app = await startWorker({ REDIS_QUEUE_URL: 'redis://127.0.0.1:1' });
  const ready = await app.inject('/health/ready');
  expect(ready.json()).toEqual({ status: 'unavailable', checks: { database: 'up', queue: 'down' } });
});

/** Marks an event as published long ago, with no job in Redis and no record from the consumer. */
const publishedBefore = (id: string, period: string) =>
  admin.query(`UPDATE core.outbox_events SET published_at = now() - $2::interval WHERE aggregate_id = $1`, [
    id,
    period,
  ]);

test('events that Redis lost are found and queued again', async () => {
  const [lost, longLost] = [await emit(), await emit()];
  await publishedBefore(lost, '6 minutes');
  await publishedBefore(longLost, '3 hours');
  expect(await relay.republishUnprocessed('15 minutes')).toBe(1);
  await settled(lost);
  expect(await relay.republishUnprocessed('15 minutes')).toBe(0);
  expect(await relay.republishUnprocessed('1 day')).toBe(1);
  await settled(longLost);
});

test('what waits on purpose is not taken for lost', async () => {
  const patient = Object.assign(new Recorder(), { name: 'test-patient', delaySeconds: 600 });
  const own = new EventQueues([patient], connectRedis(urls.queue, logger));
  const waiting = new Queue(queueName(patient), { connection: connectBlockingRedis(urls.queue, logger) });
  await vi.waitUntil(() => own.ping().then(...[() => true, () => false]));
  const search = new OutboxRelay(systemDb, own, live, logger);
  const id = await emit();
  await publishedBefore(id, '14 minutes');
  expect(await search.republishUnprocessed('15 minutes')).toBe(0);
  await publishedBefore(id, '16 minutes');
  expect(await search.republishUnprocessed('15 minutes')).toBe(1);
  await waiting.obliterate({ force: true });
  await waiting.close();
  await own.onApplicationShutdown();
});

test('upkeep deletes what is finished, keeps unpublished events and has billing compared', async () => {
  const [old, stuck] = [await emit(), await emit()];
  await admin.query(
    `UPDATE core.outbox_events SET published_at = now() - interval '8 days' WHERE aggregate_id = $1`,
    [old],
  );
  await admin.query(
    `UPDATE core.outbox_events SET created_at = now() - interval '90 days' WHERE aggregate_id = $1`,
    [stuck],
  );
  const webhook = (id: string, age: string) =>
    admin.query(
      `INSERT INTO core.webhook_events (provider, provider_event_id, type, received_at)
       VALUES ('stripe', $1, 'x', now() - $2::interval)`,
      [id, age],
    );
  const [oldHook, newHook] = [`evt_${randomUUID()}`, `evt_${randomUUID()}`];
  await Promise.all([webhook(oldHook, '31 days'), webhook(newHook, '29 days')]);
  const paying = await createOrg();
  await admin.query(
    `INSERT INTO core.billing_customers (org_id, provider_customer_id, billing_email)
     VALUES ($1, 'cus_' || $1::uuid, 'a@b.example')`,
    [paying],
  );
  await admin.query(
    `INSERT INTO core.subscriptions (org_id, plan_key, status, provider_subscription_id)
     VALUES ($1, 'pro', 'active', 'sub_' || $1::uuid)`,
    [paying],
  );
  await admin.query('UPDATE core.billing_customers SET checkout_started_at = now() WHERE org_id = $1', [
    paying,
  ]);
  const maintenance = new Maintenance(systemDb, relay, redis, logger, { hasAssistant: true });
  for (const task of Object.keys(maintenance.tasks)) await maintenance.run(task);
  expect(await count('core.outbox_events WHERE aggregate_id = $1', [old])).toBe(0);
  expect(await count('core.outbox_events WHERE aggregate_id = $1', [stuck])).toBe(1);
  expect(await count('core.webhook_events WHERE provider_event_id = $1', [oldHook])).toBe(0);
  expect(await count('core.webhook_events WHERE provider_event_id = $1', [newHook])).toBe(1);
  const checks = `core.outbox_events WHERE org_id = $1 AND type = 'billing.check_due'`;
  expect(await count(checks, [paying])).toBe(1);
});
