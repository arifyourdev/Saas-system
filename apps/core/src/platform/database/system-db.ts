import type { OnApplicationShutdown } from '@nestjs/common';
import type { Kysely, Transaction } from 'kysely';

import type { DB } from './schema.js';
import { inTransaction, openDatabase, type PoolOptions } from './transaction.js';

type SystemSchema = Pick<
  DB,
  'outbox_events' | 'processed_events' | 'idempotency_keys' | 'webhook_events' | 'organizations'
>;

/**
 * Sees every tenant, but only in the few tables that jobs need. Exists only in the worker process, and
 * the boundary check stops modules from importing it.
 */
export class SystemDb implements OnApplicationShutdown {
  readonly #db: Kysely<SystemSchema>;

  constructor(options: PoolOptions) {
    this.#db = openDatabase(options);
  }

  transaction<T>(work: (tx: Transaction<SystemSchema>) => Promise<T>): Promise<T> {
    return inTransaction(this.#db, null, work);
  }

  async onApplicationShutdown(): Promise<void> {
    await this.#db.destroy();
  }
}
