import { AsyncLocalStorage } from 'node:async_hooks';
import { setTimeout as sleep } from 'node:timers/promises';

import { Kysely, PostgresDialect, sql, type Transaction } from 'kysely';
import pg from 'pg';

import type { Logger } from '../logging/logger.js';

export interface PoolOptions {
  url: string;
  size: number;
  logger: Logger;
}

export function openDatabase<Schema>({ url, size, logger }: PoolOptions): Kysely<Schema> {
  const pool = new pg.Pool({ connectionString: url, max: size, connectionTimeoutMillis: 5_000 });
  // Without a listener, a connection dropped while idle would end the process.
  pool.on('error', (err) => {
    logger.warn({ err }, 'idle database connection lost');
  });
  return new Kysely<Schema>({ dialect: new PostgresDialect({ pool }) });
}

const retryable = new Set(['40001', '40P01']); // serialization failure, deadlock
const maxAttempts = 3;
const insideTransaction = new AsyncLocalStorage<true>();

/**
 * Runs work in one transaction, again from the start if PostgreSQL asks for a retry. So work must only
 * touch the database: a call to another service would be repeated, and would hold locks while it waits.
 */
export async function inTransaction<Schema, T>(
  db: Kysely<Schema>,
  scope: { orgId: string | null; userId: string | null } | null,
  work: (tx: Transaction<Schema>) => Promise<T>,
): Promise<T> {
  if (insideTransaction.getStore()) {
    // It would take a second connection while holding the first, and commit separately.
    throw new Error('Already in a transaction: pass the existing one instead of opening another');
  }
  for (let attempt = 1; ; attempt++) {
    try {
      return await db.transaction().execute(async (tx) => {
        if (scope) {
          // true = until this transaction ends. PgBouncer hands the connection to another tenant after it.
          await sql`select set_config('app.org_id', ${scope.orgId ?? ''}, true),
                           set_config('app.user_id', ${scope.userId ?? ''}, true)`.execute(tx);
        }
        return await insideTransaction.run(true, () => work(tx));
      });
    } catch (error) {
      const { code } = error as { code?: string };
      if (attempt >= maxAttempts || !code || !retryable.has(code)) throw error;
      await sleep(20 * 2 ** attempt * (0.5 + Math.random()));
    }
  }
}
