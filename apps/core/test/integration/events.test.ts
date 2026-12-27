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
import { OutboxRelay } from '../../src/platform/events/outbox-relay.js';
import { Maintenance } from '../../src/platform/maintenance/maintenance.js';
import { connectBlockingRedis, connectRedis } from '../../src/platform/queue/redis.js';
import { admin, count, createOrg, logger, openCoreDb, startWorker, urls } from './support.js';

type ReadableSpan = Parameters<NonNullable<NodeSDKConfiguration['traceExporter']>['export']>[0][number];

/** Its effect is a label without a unique name per event, so a second run would be visible as a second row. */
class Recorder implements EventConsumer {
  readonly name = 'test-recorder';
  readonly eventTypes = ['test.recorded', 'test.poison'];
  failuresLeft = 0;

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
const relay = new OutboxRelay(systemDb, queues, logger);
const runner = new ConsumerRunner(db, queues, connectBlockingRedis(urls.queue, logger), logger);
const inspector = new Queue(queueName(recorder), { connection: connectBlockingRedis(urls.queue, logger) });
let org: string;

beforeAll(async () => {
  // With KEEP_TEST_ENV, an earlier run left events that no consumer here will ever record.
  await admin.query(`DELETE FROM core.outbox_events WHERE type LIKE 'test.%'`);
  org = await createOrg();
  await vi.waitUntil(() => redis.status === 'ready');
  runner.onApplicationBootstrap();
});

afterAll(async () => {
  await runner.onModuleDestroy();
  await inspector.close();
  await queues.onApplicationShutdown();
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
  vi.waitUntil(async () => (await inspector.getJobCountByTypes('waiting', 'active', 'delayed')) === 0);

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
    logger,
  );
  await expect(offline.publishBatch()).rejects.toThrow();
  expect(await count('core.outbox_events WHERE aggregate_id = $1 AND published_at IS NULL', [id])).toBe(1);
  await relay.publishBatch();
  await settled(id);
});

test('a worker starts and reports not ready while Redis is down', async () => {
  const app = await startWorker({ REDIS_QUEUE_URL: 'redis://127.0.0.1:1' });
  const ready = await app.inject('/health/ready');
  expect(ready.json()).toEqual({ status: 'unavailable', checks: { database: 'up', queue: 'down' } });
});

test('events that Redis lost are found and queued again', async () => {
  const lost = await emit();
  // Marked as published long ago, with no job in Redis and no record from the consumer.
  await admin.query(
    `UPDATE core.outbox_events SET published_at = now() - interval '6 minutes' WHERE aggregate_id = $1`,
    [lost],
  );
  expect(await relay.republishUnprocessed()).toBe(1);
  await settled(lost);
  expect(await relay.republishUnprocessed()).toBe(0);
});

test('upkeep deletes finished events and keeps unpublished ones, however old', async () => {
  const [old, stuck] = [await emit(), await emit()];
  await admin.query(
    `UPDATE core.outbox_events SET published_at = now() - interval '8 days' WHERE aggregate_id = $1`,
    [old],
  );
  await admin.query(
    `UPDATE core.outbox_events SET created_at = now() - interval '90 days' WHERE aggregate_id = $1`,
    [stuck],
  );
  const maintenance = new Maintenance(systemDb, relay, redis, logger);
  for (const task of Object.keys(maintenance.tasks)) await maintenance.run(task);
  expect(await count('core.outbox_events WHERE aggregate_id = $1', [old])).toBe(0);
  expect(await count('core.outbox_events WHERE aggregate_id = $1', [stuck])).toBe(1);
});
