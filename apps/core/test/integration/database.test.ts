import { randomUUID } from 'node:crypto';

import { sql } from 'kysely';
import { beforeAll, describe, expect, test } from 'vitest';

import type { TenantTx } from '../../src/platform/database/core-db.js';
import { keepPlan } from '../../src/platform/database/prepared.js';
import { inTransaction, openDatabase } from '../../src/platform/database/transaction.js';
import { toProblem } from '../../src/platform/errors/problem.js';
import { appendEvent } from '../../src/platform/events/event.js';
import { admin, count, createOrg, logger, openCoreDb, openLine, urls } from './support.js';

const db = openCoreDb();
let a: string;
let b: string;

const addLabel = (tx: TenantTx, orgId: string, name: string) =>
  tx.insertInto('labels').values({ org_id: orgId, name, color: '#112233' }).execute();
const labels = (tx: Pick<TenantTx, 'selectFrom'>) =>
  tx.selectFrom('labels').select(['org_id', 'name']).execute();
const as = (orgId: string) => ({ orgId, userId: null });

beforeAll(async () => {
  [a, b] = await Promise.all([createOrg(), createOrg()]);
  await db.tenant(as(a), (tx) => addLabel(tx, a, 'only-a'));
  await db.tenant(as(b), (tx) => addLabel(tx, b, 'only-b'));
});

describe('tenant scope', () => {
  test('a query without a WHERE clause sees one organization', async () => {
    expect(await db.tenant(as(a), labels)).toEqual([{ org_id: a, name: 'only-a' }]);
  });

  test('no scope sees nothing', async () => {
    expect(await db.anonymous(labels)).toEqual([]);
    expect(await db.user(randomUUID(), labels)).toEqual([]);
  });

  test('writing into another organization is refused', async () => {
    await expect(db.tenant(as(a), (tx) => addLabel(tx, b, 'planted'))).rejects.toMatchObject({
      code: '42501',
    });
  });

  test('ends with its transaction, because someone else gets the connection next', async () => {
    // Without PgBouncer, so that it is the same connection for certain.
    const url = new URL(urls.core);
    url.host = new URL(urls.admin).host;
    const direct = openDatabase<object>({ url: url.href, size: 1, logger });
    const org = async (on: typeof direct) =>
      (await sql<{ org: string }>`select current_setting('app.org_id') as org`.execute(on)).rows[0]?.org;
    expect(await inTransaction(direct, as(a), org)).toBe(a);
    expect(await org(direct)).toBe('');
    await direct.destroy();
  });

  test('stays correct when tenants share connections', async () => {
    // 400 transactions over 5 client connections, some of them failing part way.
    const results = await Promise.all(
      Array.from({ length: 400 }, async (_, i) => {
        const [mine, name] = i % 2 ? [a, 'only-a'] : [b, 'only-b'];
        if (i % 7 === 0) {
          await db.tenant(as(mine), () => Promise.reject(new Error('stop'))).catch(() => undefined);
          return (await db.anonymous(labels)).length === 0;
        }
        const rows = await db.tenant(as(mine), labels);
        return rows.length === 1 && rows[0]?.name === name;
      }),
    );
    expect(results.filter((correct) => !correct)).toEqual([]);
  });
});

test('slow work of one organization leaves connections to the others', async () => {
  const shared = openCoreDb(4);
  const slow = Array.from({ length: 6 }, () =>
    shared.tenant(as(a), (tx) => sql`select pg_sleep(0.4)`.execute(tx)),
  );
  const before = performance.now();
  await shared.tenant(as(b), labels);
  expect(performance.now() - before).toBeLessThan(300);
  await Promise.all(slow);
});

test('an organization gets one piece of heavy work at a time, and all other work goes on', async () => {
  // Two of these four connections are for heavy work.
  const shared = openCoreDb(4);
  const c = await createOrg();
  const { promise: finished, resolve: finish } = Promise.withResolvers<undefined>();
  const started: string[] = [];
  const report = (orgId: string) => {
    const work = async () => {
      started.push(orgId);
      await finished;
    };
    return shared.tenant(as(orgId), work, { heavy: true });
  };
  const reports = [...Array.from({ length: 11 }, () => report(a)), report(b), report(c)];
  await expect(report(a)).rejects.toMatchObject({ code: 'unavailable' });
  await expect.poll(() => started.toSorted()).toEqual([a, b].toSorted());
  // Whatever could start has started by the time these have their answers.
  for (const orgId of [a, b, c]) await shared.tenant(as(orgId), labels);
  expect(started).toHaveLength(2);
  finish(undefined);
  await Promise.all(reports);
  expect(started).toHaveLength(13);
});

test('after heavy work, an organization rests three times as long as it took', async () => {
  const began: number[] = [];
  const report = async (tx: TenantTx) => {
    began.push(performance.now());
    await sql`select pg_sleep(0.1)`.execute(tx);
  };
  await Promise.all([1, 2].map(() => db.tenant(as(a), report, { heavy: true })));
  const [first = 0, second = 0] = began;
  expect(second - first).toBeGreaterThan(390);
});

test('losing the database in the middle of a query fails that query and nothing else', async () => {
  const running = db.tenant(as(a), (tx) => sql`select pg_sleep(10)`.execute(tx));
  const problem = running.then(
    () => null,
    (error: unknown) => toProblem(error, 'test').status,
  );
  const end = `SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE query = 'select pg_sleep(10)' AND state = 'active'`;
  await expect.poll(async () => (await admin.query(end)).rowCount).toBe(1);
  // Something to try again, not a mistake of ours.
  expect(await problem).toBe(503);
  expect(await db.tenant(as(a), labels)).toHaveLength(1);
});

test('a database that disappears without a word is given up after a while, and its successor is found', async () => {
  const line = await openLine(urls.core);
  const own = openCoreDb(1, { url: line.url, answerWithin: 500 });
  const read = () =>
    own.tenant(as(a), labels).then(
      (rows) => rows.length,
      (error: unknown) => toProblem(error, 'test').status,
    );
  expect(await read()).toBe(1);
  line.goSilent();
  expect(await read()).toBe(503);
  expect(await read()).toBe(1);
});

describe('kept plans', () => {
  const kept = (tx: Pick<TenantTx, 'selectFrom'>) =>
    tx
      .selectFrom('labels')
      .modifyFront(keepPlan)
      .select(['org_id', 'name'])
      .where('name', '<>', 'none')
      .execute();
  const one = openCoreDb(1);

  test('PostgreSQL plans a marked query a few times and then keeps the plan', async () => {
    const [before, after] = await one.tenant(as(a), async (tx) => {
      const counts = async () => {
        const { rows } = await sql<{ planned: number; runs: number }>`
          select coalesce(sum(custom_plans), 0)::int as planned,
            coalesce(sum(custom_plans + generic_plans), 0)::int as runs
          from pg_prepared_statements where statement like '%keep plan%"labels"%'`.execute(tx);
        return rows[0] ?? { planned: 0, runs: 0 };
      };
      // Not 0 if PgBouncer gives us a connection that ran it before.
      const before = await counts();
      for (let i = 0; i < 12; i++) await kept(tx);
      return [before, await counts()];
    });
    expect(after).toEqual({ planned: 5, runs: before.runs + 12 });
  });

  test('a plan kept for one organization shows another only its own rows', async () => {
    const seen = new Set<string>();
    for (let i = 0; i < 20; i++) {
      const mine = i % 2 ? a : b;
      for (const row of await one.tenant(as(mine), kept)) seen.add(`${row.org_id === mine}`);
    }
    expect([...seen]).toEqual(['true']);
    expect(await one.anonymous(kept)).toEqual([]);
  });
});

describe('transactions', () => {
  test('a failure undoes the change and its event together', async () => {
    const work = db.tenant(as(a), async (tx) => {
      await addLabel(tx, a, 'undone');
      await appendEvent(tx, { type: 'label.created', orgId: a, aggregateId: randomUUID(), payload: {} });
      throw new Error('stop');
    });
    await expect(work).rejects.toThrow('stop');
    expect(await count('core.labels WHERE name = $1', ['undone'])).toBe(0);
    // Scheduled jobs of a worker elsewhere can add events of other types at any time.
    expect(await count(`core.outbox_events WHERE org_id = $1 AND type = 'label.created'`, [a])).toBe(0);
  });

  test('an error at the very beginning is the one reported, not what followed from it', async () => {
    const work = db.tenant({ orgId: '\0', userId: null }, (tx) =>
      tx.selectFrom('projects').select('id').execute(),
    );
    await expect(work).rejects.toMatchObject({ code: '22021' }); // invalid byte sequence
  });

  test('a deadlock is retried until both sides succeed', async () => {
    const names = ['deadlock-1', 'deadlock-2'] as const;
    for (const name of names) await db.tenant(as(a), (tx) => addLabel(tx, a, name));
    let attempts = 0;
    const update = (order: readonly string[], color: string) =>
      db.tenant(as(a), async (tx) => {
        attempts++;
        for (const name of order) {
          await tx.updateTable('labels').set({ color }).where('name', '=', name).execute();
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
      });
    await Promise.all([update(names, '#aaaaaa'), update(names.toReversed(), '#bbbbbb')]);
    expect(attempts).toBeGreaterThan(2);
  });

  test('opening one inside another is an error, not a second connection', async () => {
    // With a single connection, waiting for a second one would never end.
    const one = openCoreDb(1);
    await expect(one.tenant(as(a), () => one.anonymous(labels))).rejects.toThrow(/Already in a transaction/);
    const heavy = { heavy: true };
    const inside = one.tenant(as(a), () => one.tenant(as(a), labels, heavy), heavy);
    await expect(inside).rejects.toThrow(/Already in a transaction/);
  });
});
