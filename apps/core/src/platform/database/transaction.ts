import { AsyncLocalStorage } from 'node:async_hooks';
import { setTimeout as sleep } from 'node:timers/promises';

import {
  CompiledQuery,
  Kysely,
  PostgresDialect,
  PostgresDriver,
  type DatabaseConnection,
  type Transaction,
  type TransactionSettings,
} from 'kysely';
import pg from 'pg';

import type { Logger } from '../logging/logger.js';
import { mark, namingClient, StatementNames } from './prepared.js';

export interface PoolOptions {
  url: string;
  size: number;
  logger: Logger;
  /** Milliseconds. PostgreSQL ends every statement before that (statement_timeout in db/bootstrap/00_roles.sql). */
  answerWithin?: number;
}

/** For whom a transaction runs. Null where nothing depends on it. */
type Scope = { orgId: string | null; userId: string | null } | null;

const current = new AsyncLocalStorage<Scope>();

export function openDatabase<Schema>(options: PoolOptions): Kysely<Schema> {
  const { url, size, logger, answerWithin = 20_000 } = options;
  const pool = new pg.Pool({
    connectionString: url,
    max: size,
    connectionTimeoutMillis: 5_000,
    // No answer by then means that the computer at the other end is gone without a word. The driver closes the connection,
    // and the next one finds the successor. The operating system would wait for a quarter of an hour.
    query_timeout: answerWithin,
    // Statements go out at once and not only after the answer to the one before.
    pipeline: true,
    Client: namingClient(new StatementNames()),
  });
  // A lost connection fails the query that uses it. Without listeners it would also end the process, and a database that
  // fails over would take every server down with it. The pool only listens to connections that are idle.
  pool.on('connect', (client) => {
    client.on('error', (err) => {
      logger.warn({ err }, 'database connection lost');
    });
  });
  pool.on('error', () => undefined);
  return new Kysely<Schema>({ dialect: new Dialect(pool) });
}

class Dialect extends PostgresDialect {
  constructor(private readonly pool: pg.Pool) {
    super({ pool });
  }

  override createDriver(): PostgresDriver {
    return new Driver({ pool: this.pool });
  }
}

/**
 * Sends the first query of a transaction right behind its beginning. Waiting for the answers in between kept database
 * connections idle for almost as long as all queries took together, and there are few connections.
 */
class Driver extends PostgresDriver {
  readonly #begun = new WeakMap<DatabaseConnection, Promise<unknown>>();

  override beginTransaction(connection: DatabaseConnection, settings: TransactionSettings): Promise<void> {
    const steps: Promise<unknown>[] = [super.beginTransaction(connection, settings)];
    const scope = current.getStore();
    if (scope) {
      // true = until this transaction ends. PgBouncer hands the connection to another tenant after it.
      const text = `select ${mark} set_config('app.org_id', $1, true), set_config('app.user_id', $2, true)`;
      // eslint-disable-next-line no-restricted-syntax -- always the same, with the IDs as parameters
      steps.push(connection.executeQuery(CompiledQuery.raw(text, [scope.orgId ?? '', scope.userId ?? ''])));
    }
    const begun = Promise.all(steps);
    // Row-level security shows nothing until the settings are there, so nothing depends on this answer being first.
    begun.catch(() => undefined);
    this.#begun.set(connection, begun);
    return Promise.resolve();
  }

  override async commitTransaction(connection: DatabaseConnection): Promise<void> {
    await this.#begun.get(connection);
    await super.commitTransaction(connection);
  }

  override async rollbackTransaction(...[connection]: Parameters<PostgresDriver['rollbackTransaction']>) {
    // Fails if the connection is gone, which also undoes the transaction. Such a connection is not used again.
    await super.rollbackTransaction(connection).catch(() => undefined);
    // If this is what went wrong, it is the error to report. All others only followed from it.
    await this.#begun.get(connection);
  }
}

const retryable = new Set(['40001', '40P01']); // serialization failure, deadlock
const maxAttempts = 3;

export function refuseInsideTransaction(): void {
  if (current.getStore() === undefined) return;
  // It would take a second connection while holding the first, and commit separately.
  throw new Error('Already in a transaction: pass the existing one instead of opening another');
}

/**
 * Runs work in one transaction, again from the start if PostgreSQL asks for a retry. So work must only
 * touch the database: a call to another service would be repeated, and would hold locks while it waits.
 */
export async function inTransaction<Schema, T>(
  db: Kysely<Schema>,
  scope: Scope,
  work: (tx: Transaction<Schema>) => Promise<T>,
): Promise<T> {
  refuseInsideTransaction();
  for (let attempt = 1; ; attempt++) {
    try {
      return await current.run(scope, () => db.transaction().execute(work));
    } catch (error) {
      const { code } = error as { code?: string };
      if (attempt >= maxAttempts || !code || !retryable.has(code)) throw error;
      await sleep(20 * 2 ** attempt * (0.5 + Math.random()));
    }
  }
}
