import type { OnApplicationShutdown } from '@nestjs/common';
import { sql, type Kysely, type Transaction } from 'kysely';

import { markApplied } from './request-claim.js';
import type { DB } from './schema.js';
import { inTransaction, openDatabase, refuseInsideTransaction, type PoolOptions } from './transaction.js';
import { Turns } from './turns.js';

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
  readonly #turns: Turns;
  readonly #heavyTurns: Turns;

  constructor(options: PoolOptions) {
    this.#db = openDatabase(options);
    // Even if one organization keeps every server busy, the servers together leave connections of PgBouncer to others.
    const share = Math.ceil(options.size * 0.3);
    this.#turns = new Turns({ all: options.size, forOne: share });
    // With this rest, all reports of an organization together keep at most a quarter of one connection busy.
    this.#heavyTurns = new Turns({ all: share, forOne: 1, waiting: 10, rest: 3 });
  }

  /**
   * Work inside one organization. userId is null for background jobs. Heavy is what reads thousands of rows, such as a
   * report: an organization gets one of these at a time on each server, with a rest in between. Its other work goes on.
   */
  tenant<T>(
    scope: { orgId: string; userId: string | null },
    work: (tx: TenantTx) => Promise<T>,
    { heavy = false } = {},
  ): Promise<T> {
    const run = async (tx: Tx) => {
      const result = await work(tx as TenantTx);
      await markApplied(tx, scope);
      return result;
    };
    return this.#run(scope, run, heavy);
  }

  /** Work for a signed-in user before an organization is chosen, such as listing their organizations. */
  user<T>(userId: string, work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.#run({ orgId: null, userId }, work);
  }

  /** Work with neither, such as reading public plans. Sees no tenant rows. */
  anonymous<T>(work: (tx: Tx) => Promise<T>): Promise<T> {
    return this.#run({ orgId: null, userId: null }, work);
  }

  async #run<T>(
    scope: { orgId: string | null; userId: string | null },
    work: (tx: Tx) => Promise<T>,
    heavy = false,
  ): Promise<T> {
    // Before waiting for a turn, or it could wait for itself.
    refuseInsideTransaction();
    const start = () => this.#turns.take(scope.orgId, () => inTransaction(this.#db, scope, work));
    return await (heavy ? this.#heavyTurns.take(scope.orgId, start) : start());
  }

  async ping(): Promise<void> {
    await sql`select 1`.execute(this.#db);
  }

  // Runs after HTTP requests and jobs have finished.
  async onApplicationShutdown(): Promise<void> {
    await this.#db.destroy();
  }
}
