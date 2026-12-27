import type { OnApplicationShutdown } from '@nestjs/common';
import { sql, type Kysely, type Transaction } from 'kysely';

import { markApplied } from './request-claim.js';
import type { DB } from './schema.js';
import { inTransaction, openDatabase, type PoolOptions } from './transaction.js';

/** app_core cannot read credentials, so queries on those tables should not compile either. */
type CoreSchema = Omit<DB, Exclude<Extract<keyof DB, `identity.${string}`>, 'identity.users'>>;

export type Tx = Transaction<CoreSchema>;

declare const tenant: unique symbol;
/** A transaction with an organization set. Repositories of tenant data ask for this type. */
export type TenantTx = Tx & { readonly [tenant]: true };

/**
 * The only way to reach application data. There is no method that returns a connection, so a query
 * without a declared scope cannot be written. Row-level security then applies the scope.
 */
export class CoreDb implements OnApplicationShutdown {
  readonly #db: Kysely<CoreSchema>;

  constructor(options: PoolOptions) {
    this.#db = openDatabase(options);
  }

  /** Work inside one organization. userId is null for background jobs. */
  tenant<T>(scope: { orgId: string; userId: string | null }, work: (tx: TenantTx) => Promise<T>): Promise<T> {
    return inTransaction(this.#db, scope, async (tx) => {
      const result = await work(tx as TenantTx);
      await markApplied(tx, scope);
      return result;
    });
  }

  /** Work for a signed-in user before an organization is chosen, such as listing their organizations. */
  user<T>(userId: string, work: (tx: Tx) => Promise<T>): Promise<T> {
    return inTransaction(this.#db, { orgId: null, userId }, work);
  }

  /** Work with neither, such as reading public plans. Sees no tenant rows. */
  anonymous<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    return inTransaction(this.#db, { orgId: null, userId: null }, work);
  }

  async ping(): Promise<void> {
    await sql`select 1`.execute(this.#db);
  }

  // Runs after HTTP requests and jobs have finished.
  async onApplicationShutdown(): Promise<void> {
    await this.#db.destroy();
  }
}
