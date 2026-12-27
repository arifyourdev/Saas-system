import type { PageQuery } from '@saas/contracts';
import { sql, type RawBuilder, type SelectQueryBuilder } from 'kysely';

import { decodeCursor, encodeCursor } from './cursor.js';

interface Order {
  /** What to sort by. Must never be null. */
  by: RawBuilder<unknown>;
  type: 'text' | 'timestamptz' | 'date' | 'int' | 'uuid';
  descending?: boolean;
  /** A unique UUID, which keeps rows with an equal sort value in a fixed order. */
  id: RawBuilder<unknown>;
}

/**
 * Sorts a list and returns one page. Continues after the last row seen, not after a number of rows, so nothing
 * is skipped or repeated when the list changes in between.
 */
export async function readPage<DB, Tables extends keyof DB, Row>(
  query: SelectQueryBuilder<DB, Tables, Row>,
  { cursor, limit }: PageQuery,
  { by, type, descending = false, id }: Order,
): Promise<{ rows: Row[]; nextCursor: string | null }> {
  // As text, because PostgreSQL keeps microseconds and JavaScript does not.
  let sorted = query.select([
    sql<string>`(${by})::text`.as('page_position'),
    sql<string>`${id}`.as('page_id'),
  ]);
  if (cursor !== undefined) {
    const after = decodeCursor(cursor);
    sorted = sorted.where(
      sql<boolean>`(${by}, ${id}) ${sql.raw(descending ? '<' : '>')} (${after.position}::${sql.raw(type)}, ${after.id}::uuid)`,
    );
  }
  const direction = sql.raw(descending ? 'desc' : 'asc');
  const rows = (await sorted
    .orderBy(sql`${by} ${direction}, ${id} ${direction}`)
    .limit(limit + 1)
    .execute()) as (Row & { page_position: string; page_id: string })[];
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
