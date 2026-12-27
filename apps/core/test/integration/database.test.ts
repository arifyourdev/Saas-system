import { randomUUID } from 'node:crypto';

import { beforeAll, describe, expect, test } from 'vitest';

import type { TenantTx } from '../../src/platform/database/core-db.js';
import { appendEvent } from '../../src/platform/events/event.js';
import { count, createOrg, openCoreDb } from './support.js';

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

describe('transactions', () => {
  test('a failure undoes the change and its event together', async () => {
    const work = db.tenant(as(a), async (tx) => {
      await addLabel(tx, a, 'undone');
      await appendEvent(tx, { type: 'label.created', orgId: a, aggregateId: randomUUID(), payload: {} });
      throw new Error('stop');
    });
    await expect(work).rejects.toThrow('stop');
    expect(await count('core.labels WHERE name = $1', ['undone'])).toBe(0);
    expect(await count('core.outbox_events WHERE org_id = $1', [a])).toBe(0);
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
    await expect(db.tenant(as(a), () => db.anonymous(labels))).rejects.toThrow(/Already in a transaction/);
  });
});
