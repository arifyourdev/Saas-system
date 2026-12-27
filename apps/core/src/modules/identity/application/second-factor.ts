import { randomBytes } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';

import { AttemptLimiter } from '../../../platform/cache/attempt-limiter.js';
import { Keyring } from '../../../platform/crypto/keyring.js';
import { IdentityDb, type IdentityTx } from '../../../platform/database/identity-db.js';
import { AppError } from '../../../platform/errors/app-error.js';
import type { Principal } from '../../../platform/http/access.js';
import { base32, matchTotp } from '../domain/totp.js';
import { requestEmail } from './notices.js';
import { Sessions } from './sessions.js';

const recoveryCodeCount = 10;

@Injectable()
export class SecondFactor {
  constructor(
    private readonly db: IdentityDb,
    private readonly keyring: Keyring,
    private readonly limiter: AttemptLimiter,
    private readonly sessions: Sessions,
  ) {}

  async isEnabled(tx: IdentityTx, userId: string): Promise<boolean> {
    const row = await tx
      .selectFrom('identity.mfa_factors')
      .select('id')
      .where('user_id', '=', userId)
      .where('confirmed_at', 'is not', null)
      .executeTakeFirst();
    return row !== undefined;
  }

  /** Six digits can be guessed, so attempts slow down per person, whichever session they come from. */
  async limit(userId: string): Promise<void> {
    const wait = await this.limiter.attempt(`mfa:${userId}`, {
      free: 5,
      baseSeconds: 30,
      maxSeconds: 900,
      forgetSeconds: 3600,
    });
    if (wait > 0) throw new AppError('rate_limited', undefined, undefined, wait);
  }

  /** Accepts an authenticator code or a recovery code. Either works once. */
  async verify(tx: IdentityTx, userId: string, code: string): Promise<boolean> {
    return /^\d{6}$/.test(code)
      ? await this.useTotp(tx, userId, code)
      : await this.useRecoveryCode(tx, userId, code);
  }

  async succeeded(userId: string): Promise<void> {
    await this.limiter.reset(`mfa:${userId}`);
  }

  /** Creates a secret that does nothing until confirm() proves the app has it. */
  async setUp(principal: Principal, email: string): Promise<{ secret: string; uri: string }> {
    const secret = randomBytes(20);
    const { keyId, ciphertext } = this.keyring.encrypt('totp-secret', secret, principal.userId);
    await this.db.transaction(async (tx) => {
      await this.sessions.requireRecentProof(tx, principal);
      const values = { secret_ciphertext: ciphertext, encryption_key_id: keyId, last_used_step: null };
      const row = await tx
        .insertInto('identity.mfa_factors')
        .values({ user_id: principal.userId, ...values })
        // Replaces an unfinished attempt, never a working factor.
        .onConflict((conflict) =>
          conflict
            .columns(['user_id', 'kind'])
            .doUpdateSet(values)
            .where('identity.mfa_factors.confirmed_at', 'is', null),
        )
        .returning('id')
        .executeTakeFirst();
      if (!row) throw new AppError('conflict', 'Two-step sign-in is already on');
    });
    const encoded = base32(secret);
    const label = encodeURIComponent(`SaaS:${email}`);
    return { secret: encoded, uri: `otpauth://totp/${label}?secret=${encoded}&issuer=SaaS` };
  }

  async confirm(principal: Principal, code: string): Promise<string[]> {
    await this.limit(principal.userId);
    const codes = await this.db.transaction(async (tx) => {
      const pending = await tx
        .updateTable('identity.mfa_factors')
        .set({ confirmed_at: sql<Date>`now()` })
        .where('user_id', '=', principal.userId)
        .where('confirmed_at', 'is', null)
        .returning('id')
        .executeTakeFirst();
      if (!pending || !(await this.useTotp(tx, principal.userId, code)))
        throw new AppError('invalid_credentials');
      await tx
        .updateTable('identity.sessions')
        .set({ mfa_verified_at: sql<Date>`now()`, authenticated_at: sql<Date>`now()` })
        .where('id', '=', principal.sessionId)
        .execute();
      await requestEmail(tx, principal.userId, 'mfa_enabled');
      return await this.replaceRecoveryCodes(tx, principal.userId);
    });
    await this.succeeded(principal.userId);
    await this.sessions.rememberMfa(principal.sessionId, true);
    return codes;
  }

  async renewRecoveryCodes(principal: Principal): Promise<string[]> {
    return await this.db.transaction(async (tx) => {
      await this.sessions.requireRecentProof(tx, principal);
      if (!(await this.isEnabled(tx, principal.userId)))
        throw new AppError('rule_violated', 'Two-step sign-in is off');
      return await this.replaceRecoveryCodes(tx, principal.userId);
    });
  }

  async disable(principal: Principal): Promise<void> {
    const sessions = await this.db.transaction(async (tx) => {
      await this.sessions.requireRecentProof(tx, principal);
      const removed = await tx
        .deleteFrom('identity.mfa_factors')
        .where('user_id', '=', principal.userId)
        .executeTakeFirst();
      if (removed.numDeletedRows === 0n) return [];
      await tx.deleteFrom('identity.recovery_codes').where('user_id', '=', principal.userId).execute();
      await tx
        .updateTable('identity.devices')
        .set({ mfa_trusted_until: null })
        .where('user_id', '=', principal.userId)
        .execute();
      await requestEmail(tx, principal.userId, 'mfa_disabled');
      return await tx
        .updateTable('identity.sessions')
        .set({ mfa_verified_at: null })
        .where('user_id', '=', principal.userId)
        .where('revoked_at', 'is', null)
        .returning('id')
        .execute();
    });
    await Promise.all(sessions.map(({ id }) => this.sessions.rememberMfa(id, false)));
  }

  private async useTotp(tx: IdentityTx, userId: string, code: string): Promise<boolean> {
    const factor = await tx
      .selectFrom('identity.mfa_factors')
      .select(['id', 'secret_ciphertext', 'encryption_key_id'])
      .where('user_id', '=', userId)
      .where('confirmed_at', 'is not', null)
      .executeTakeFirst();
    if (!factor) return false;
    const secret = this.keyring.decrypt(
      'totp-secret',
      factor.encryption_key_id,
      factor.secret_ciphertext,
      userId,
    );
    const step = matchTotp(secret, code);
    if (step === null) return false;
    // The condition refuses a code that was already used, even if two requests arrive together.
    const used = await tx
      .updateTable('identity.mfa_factors')
      .set({ last_used_step: step })
      .where('id', '=', factor.id)
      .where((eb) => eb.or([eb('last_used_step', 'is', null), eb('last_used_step', '<', String(step))]))
      .executeTakeFirst();
    return used.numUpdatedRows === 1n;
  }

  private async useRecoveryCode(tx: IdentityTx, userId: string, code: string): Promise<boolean> {
    const used = await tx
      .updateTable('identity.recovery_codes')
      .set({ used_at: sql<Date>`now()` })
      .where('user_id', '=', userId)
      .where('used_at', 'is', null)
      .where('code_hash', 'in', this.keyring.macs('recovery-code', `${userId}:${normalize(code)}`))
      .executeTakeFirst();
    return used.numUpdatedRows === 1n;
  }

  private async replaceRecoveryCodes(tx: IdentityTx, userId: string): Promise<string[]> {
    const codes = Array.from({ length: recoveryCodeCount }, () => base32(randomBytes(10)).toLowerCase());
    await tx.deleteFrom('identity.recovery_codes').where('user_id', '=', userId).execute();
    await tx
      .insertInto('identity.recovery_codes')
      .values(
        // Keyed, because people type these, so they are shorter than other tokens.
        codes.map((code) => ({
          user_id: userId,
          code_hash: this.keyring.macs('recovery-code', `${userId}:${code}`)[0],
        })),
      )
      .execute();
    return codes.map((code) => (code.match(/.{4}/g) ?? []).join('-'));
  }
}

const normalize = (code: string): string => code.toLowerCase().replace(/[\s-]/g, '');
