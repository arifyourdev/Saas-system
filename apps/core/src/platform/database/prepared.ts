import { createHash } from 'node:crypto';
import type { Socket } from 'node:net';

import { sql } from 'kysely';
import pg from 'pg';

export const mark = '/* keep plan */';

/**
 * Put this into a query that runs often: `.modifyFront(keepPlan)`, or right after `select`. PostgreSQL then plans it a
 * few times and keeps the plan. Planning our larger queries takes twice as long as running them.
 *
 * Only for queries that read by a complete key and leave PostgreSQL nothing to choose. A kept plan is made for an
 * organization of average size, where reading everything can be cheapest. In a large one the same plan can take hundreds
 * of times longer than a fresh one. After marking a query, compare both with `pnpm load plans`.
 */
// eslint-disable-next-line no-restricted-syntax -- a comment, always the same
export const keepPlan = sql.raw(mark);

/** Below max_prepared_statements in pgbouncer.ini, or PgBouncer would keep replacing them. */
const maxNames = 150;

/** Names the marked statements, because PostgreSQL keeps plans by name. */
export class StatementNames {
  readonly #names = new Map<string, string>();

  of(text: string): string | undefined {
    const known = this.#names.get(text);
    if (known !== undefined || !text.includes(mark) || this.#names.size >= maxNames) return known;
    const name = `s${createHash('sha256').update(text).digest('hex').slice(0, 24)}`;
    this.#names.set(text, name);
    return name;
  }
}

/**
 * A connection that names its statements, which `pg` prepares once for each connection, and that sends the first
 * statements of a transaction as one message. Each message costs the operating system as much time as a small query.
 */
export function namingClient(names: StatementNames): typeof pg.Client {
  return class extends pg.Client {
    // The driver has many forms of query(). Kysely uses this one, and all others pass through unchanged.
    override query(...args: unknown[]): never {
      const query = super.query.bind(this) as (...args: unknown[]) => never;
      const [text, values, ...others] = args;
      if (text === 'begin') {
        const { stream } = (this as unknown as { connection: { stream: Socket } }).connection;
        stream.cork();
        setImmediate(() => {
          stream.uncork();
        });
      }
      const name = typeof text === 'string' && Array.isArray(values) ? names.of(text) : undefined;
      return name === undefined ? query(...args) : query({ text, values, name }, ...others);
    }
  };
}
