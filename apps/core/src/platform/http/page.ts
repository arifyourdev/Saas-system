import type { PageQuery } from '@saas/contracts';
import { sql, type RawBuilder, type SelectQueryBuilder } from 'kysely';

import { decodeCursor, encodeCursor, type PositionType } from './cursor.js';

interface Order {
  /** What to sort by. Must never be null. */
  by: RawBuilder<unknown>;
  type: PositionType;
  descending?: boolean;
  /** A unique UUID, which keeps rows with an equal sort value in a fixed order. */
  id: RawBuilder<unknown>;
}

/**
 * Sorts a list and keeps one page and one row more, which tells whether there is a next page. Continues after the last
 * row seen, not after a number of rows, so nothing is skipped or repeated when the list changes in between.
 */
export function onePage<DB, Tables extends keyof DB, Row>(
  query: SelectQueryBuilder<DB, Tables, Row>,
  { cursor, limit }: PageQuery,
  { by, type, descending = false, id }: Order,
): SelectQueryBuilder<DB, Tables, Row> {
  const [after, direction] = descending ? [sql`<`, sql`desc`] : [sql`>`, sql`asc`];
  let page = query;
  if (cursor !== undefined) {
    const last = decodeCursor(cursor, type);
    // eslint-disable-next-line no-restricted-syntax -- one of a few names in our code
    const position = sql`${last.position}::${sql.raw(type)}`;
    page = page.where(sql<boolean>`(${by}, ${id}) ${after} (${position}, ${last.id}::uuid)`);
  }
  return page.orderBy(sql`${by} ${direction}, ${id} ${direction}`).limit(limit + 1);
}

/** Reads one page, and where the next one starts. */
export async function readPage<DB, Tables extends keyof DB, Row>(
  query: SelectQueryBuilder<DB, Tables, Row>,
  wanted: PageQuery,
  order: Order,
): Promise<{ rows: Row[]; nextCursor: string | null }> {
  const { limit } = wanted;
  // As text, because PostgreSQL keeps microseconds and JavaScript does not.
  const placed = query.select([
    sql<string>`(${order.by})::text`.as('page_position'),
    sql<string>`${order.id}`.as('page_id'),
  ]);
  const rows = (await onePage(placed, wanted, order).execute()) as (Row & {
    page_position: string;
    page_id: string;
  })[];
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    rows: page,
    nextCursor:
      rows.length > limit && last ? encodeCursor({ position: last.page_position, id: last.page_id }) : null,
  };
}

/** For `ilike`: finds the text anywhere, taking % and _ literally. */
export const containing = (text: string): string => `%${text.replace(/[\\%_]/g, '\\$&')}%`;
