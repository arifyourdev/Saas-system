import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';

import { Keyring, sha256 } from '../../../platform/crypto/keyring.js';
import type { IdentityTx } from '../../../platform/database/identity-db.js';
import { AppError } from '../../../platform/errors/app-error.js';

type Purpose = 'verify_email' | 'reset_password';
const lifetime: Record<Purpose, string> = { verify_email: '24 hours', reset_password: '1 hour' };

/**
 * Single-use links sent by email. The token is computed from the row's ID with a key the database does not
 * have. So neither the database, the outbox nor the queue ever holds a working link, and the worker can still
 * write one into the email.
 */
@Injectable()
export class Links {
  constructor(private readonly keyring: Keyring) {}

  /** Older links for the same purpose stop working. Returns the row's ID, not the token. */
  async create(tx: IdentityTx, userId: string, purpose: Purpose): Promise<string> {
    await this.cancel(tx, userId, purpose);
    const id = randomUUID();
    const [mac] = this.keyring.macs('email-link', id);
    await tx
      .insertInto('identity.one_time_tokens')
      .values({
        id,
        user_id: userId,
        purpose,
        token_hash: sha256(mac.toString('base64url')),
        expires_at: sql<Date>`now() + ${lifetime[purpose]}::interval`,
      })
      .execute();
    return id;
  }

  async cancel(tx: IdentityTx, userId: string, purpose: Purpose): Promise<void> {
    await tx
      .updateTable('identity.one_time_tokens')
      .set({ used_at: sql<Date>`now()` })
      .where('user_id', '=', userId)
      .where('purpose', '=', purpose)
      .where('used_at', 'is', null)
      .execute();
  }

  /** The token to put in an email, or null if the link was used, replaced or has expired since. */
  async tokenFor(tx: IdentityTx, id: string): Promise<string | null> {
    const row = await tx
      .selectFrom('identity.one_time_tokens')
      .select('token_hash')
      .where('id', '=', id)
      .where('used_at', 'is', null)
      .where('expires_at', '>', sql<Date>`now()`)
      .executeTakeFirst();
    if (!row) return null;
    const tokens = this.keyring.macs('email-link', id).map((mac) => mac.toString('base64url'));
    return tokens.find((token) => sha256(token).equals(row.token_hash)) ?? null;
  }

  /** Checks without using it, so that slow work such as hashing happens only for real links. */
  async check(tx: IdentityTx, token: string, purpose: Purpose): Promise<void> {
    const row = await tx
      .selectFrom('identity.one_time_tokens')
      .select('id')
      .where('token_hash', '=', sha256(token))
      .where('purpose', '=', purpose)
      .where('used_at', 'is', null)
      .where('expires_at', '>', sql<Date>`now()`)
      .executeTakeFirst();
    if (!row) throw new AppError('invalid_link');
  }

  /** Uses the link up and returns whose it was. One statement, so two requests cannot both succeed. */
  async consume(tx: IdentityTx, token: string, purpose: Purpose): Promise<string> {
    const row = await tx
      .updateTable('identity.one_time_tokens')
      .set({ used_at: sql<Date>`now()` })
      .where('token_hash', '=', sha256(token))
      .where('purpose', '=', purpose)
      .where('used_at', 'is', null)
      .where('expires_at', '>', sql<Date>`now()`)
      .returning('user_id')
      .executeTakeFirst();
    if (!row) throw new AppError('invalid_link');
    return row.user_id;
  }
}
