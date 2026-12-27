import { Injectable } from '@nestjs/common';
import type { PageQuery } from '@saas/contracts';
import { sql } from 'kysely';

import { sha256 } from '../../../platform/crypto/keyring.js';
import { IdentityDb, type IdentityTx } from '../../../platform/database/identity-db.js';
import { decodeCursor, encodeCursor } from '../../../platform/http/cursor.js';
import type { Client, SignInMethod } from './client.js';

type Outcome =
  'success' | 'bad_password' | 'unknown_user' | 'mfa_failed' | 'throttled' | 'suspended' | 'token_reuse';

export async function recordLogin(
  tx: IdentityTx,
  outcome: Outcome,
  method: SignInMethod | 'refresh',
  client: Client,
  who: { userId: string } | { email: string },
): Promise<void> {
  await tx
    .insertInto('identity.login_events')
    .values({
      outcome,
      method,
      ip: client.ip,
      user_agent: client.userAgent,
      ...('userId' in who ? { user_id: who.userId } : { email_hash: sha256(who.email) }),
    })
    .execute();
}

@Injectable()
export class LoginHistory {
  constructor(private readonly db: IdentityDb) {}

  async list(userId: string, { cursor, limit }: PageQuery) {
    const after = cursor === undefined ? null : decodeCursor(cursor);
    const rows = await this.db.transaction((tx) => {
      let query = tx
        .selectFrom('identity.login_events')
        // PostgreSQL keeps microseconds and JavaScript does not, so the position is kept as text.
        .select([
          'id',
          'occurred_at',
          'outcome',
          'method',
          'ip',
          'user_agent',
          sql<string>`occurred_at::text`.as('position'),
        ])
        .where('user_id', '=', userId);
      if (after)
        query = query.where(
          sql<boolean>`(occurred_at, id) < (${after.position}::timestamptz, ${after.id}::uuid)`,
        );
      return query
        .orderBy('occurred_at', 'desc')
        .orderBy('id', 'desc')
        .limit(limit + 1)
        .execute();
    });
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return { rows: page, nextCursor: rows.length > limit && last ? encodeCursor(last) : null };
  }
}
