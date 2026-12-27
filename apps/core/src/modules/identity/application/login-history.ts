import { Injectable } from '@nestjs/common';
import type { PageQuery } from '@saas/contracts';
import { sql } from 'kysely';

import { sha256 } from '../../../platform/crypto/keyring.js';
import { IdentityDb, type IdentityTx } from '../../../platform/database/identity-db.js';
import { readPage } from '../../../platform/http/page.js';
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

  async list(userId: string, page: PageQuery) {
    return await this.db.transaction((tx) =>
      readPage(
        tx
          .selectFrom('identity.login_events')
          .select(['id', 'occurred_at', 'outcome', 'method', 'ip', 'user_agent'])
          .where('user_id', '=', userId),
        page,
        { by: sql`occurred_at`, type: 'timestamptz', descending: true, id: sql`id` },
      ),
    );
  }
}
