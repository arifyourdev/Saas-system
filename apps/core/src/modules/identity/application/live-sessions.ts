import { sql } from 'kysely';

import type { Tx } from '../../../platform/database/core-db.js';

export interface LiveSession {
  userId: string;
  mfa: boolean;
}

/**
 * Which of these sessions can still be used, by ID. For processes without access to the identity database. Not
 * cached: they ask once for each connection, and then keep it open.
 */
export async function readLiveSessions(
  tx: Tx,
  sessionIds: readonly string[],
): Promise<Map<string, LiveSession>> {
  const { rows } = await sql<{ session_id: string; user_id: string; mfa: boolean }>`
    select session_id, user_id, mfa from app.live_sessions(${sessionIds}::uuid[])`.execute(tx);
  return new Map(rows.map((row) => [row.session_id, { userId: row.user_id, mfa: row.mfa }]));
}
