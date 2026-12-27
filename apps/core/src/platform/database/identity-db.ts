import type { OnApplicationShutdown } from '@nestjs/common';
import type { Kysely, Transaction } from 'kysely';

import type { DB } from './schema.js';
import { inTransaction, openDatabase, type PoolOptions } from './transaction.js';

type IdentitySchema = Pick<DB, Extract<keyof DB, `identity.${string}`>>;
export type IdentityTx = Transaction<IdentitySchema>;

/**
 * Users and credentials, through a database role that cannot read tenant data. The boundary check lets only
 * the identity module import this.
 */
export class IdentityDb implements OnApplicationShutdown {
  readonly #db: Kysely<IdentitySchema>;

  constructor(options: PoolOptions) {
    this.#db = openDatabase(options);
  }

  transaction<T>(work: (tx: IdentityTx) => Promise<T>): Promise<T> {
    return inTransaction(this.#db, { orgId: null, userId: null }, work);
  }

  async onApplicationShutdown(): Promise<void> {
    await this.#db.destroy();
  }
}
