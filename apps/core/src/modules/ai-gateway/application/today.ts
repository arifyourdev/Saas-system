import { sql } from 'kysely';

import type { TenantTx } from '../../../platform/database/core-db.js';

export interface Today {
  /** Where the organization is, which can be another day than where the server is. */
  date: string;
  weekday: string;
  timezone: string;
}

export async function readToday(tx: TenantTx, orgId: string): Promise<Today> {
  const { timezone } = await tx
    .selectFrom('organizations')
    .select(sql<string | null>`settings->>'timezone'`.as('timezone'))
    .where('id', '=', orgId)
    .executeTakeFirstOrThrow();
  return todayIn(timezone ?? 'UTC');
}

export function todayIn(timezone: string, now = new Date()): Today {
  const format = (locale: string, options: Intl.DateTimeFormatOptions): string =>
    new Intl.DateTimeFormat(locale, { timeZone: timezone, ...options }).format(now);
  return {
    // Written as 2026-12-28 in this locale.
    date: format('sv-SE', { year: 'numeric', month: '2-digit', day: '2-digit' }),
    weekday: format('en', { weekday: 'long' }),
    timezone,
  };
}
