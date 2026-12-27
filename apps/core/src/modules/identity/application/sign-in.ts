import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { z } from 'zod';

import { AttemptLimiter } from '../../../platform/cache/attempt-limiter.js';
import { Keyring, sha256 } from '../../../platform/crypto/keyring.js';
import { IdentityDb, type IdentityTx } from '../../../platform/database/identity-db.js';
import { AppError } from '../../../platform/errors/app-error.js';
import type { Principal } from '../../../platform/http/access.js';
import { Passwords } from '../infrastructure/passwords.js';
import type { Client, SignInMethod } from './client.js';
import { recordLogin } from './login-history.js';
import { SecondFactor } from './second-factor.js';
import { deviceHash, Sessions, type IssuedSession } from './sessions.js';

/** Proof that the first step passed, held by the browser in a sealed cookie. */
export const pendingSeconds = 5 * 60;
const pendingSchema = z.object({ userId: z.uuid(), method: z.enum(['password', 'google', 'github']) });

export type SignInOutcome = { session: IssuedSession } | { pending: string };

const accountPolicy = { free: 5, baseSeconds: 5, maxSeconds: 900, forgetSeconds: 3600 };
/** Loose, because an office can share one address. Successful sign-ins do not count. */
const addressPolicy = { free: 50, baseSeconds: 30, maxSeconds: 900, forgetSeconds: 900 };

@Injectable()
export class SignIn {
  constructor(
    private readonly db: IdentityDb,
    private readonly passwords: Passwords,
    private readonly limiter: AttemptLimiter,
    private readonly secondFactor: SecondFactor,
    private readonly sessions: Sessions,
    private readonly keyring: Keyring,
  ) {}

  async withPassword(email: string, password: string, client: Client): Promise<SignInOutcome> {
    const addressKey = `ip:${addressGroup(client.ip)}`;
    await this.allow(addressKey, addressPolicy);

    const account = await this.db.transaction(async (tx) => {
      const user = await tx
        .selectFrom('identity.users as u')
        .leftJoin('identity.password_credentials as p', 'p.user_id', 'u.id')
        .select(['u.id', 'u.status', 'p.password_hash'])
        .where(sql`lower(u.email)`, '=', email)
        .executeTakeFirst();
      if (!user) return null;
      const device = client.deviceToken
        ? await tx
            .selectFrom('identity.devices')
            .select('id')
            .where('user_id', '=', user.id)
            .where('token_hash', '=', deviceHash(user.id, client.deviceToken))
            .executeTakeFirst()
        : undefined;
      return { ...user, deviceId: device?.id };
    });

    // A browser this person has used before is counted apart, so strangers' guesses do not slow them down.
    // Otherwise the count is by address typed, existing or not, so a delay reveals nothing.
    const accountKey = account?.deviceId
      ? `device:${account.deviceId}`
      : `email:${sha256(email).toString('base64url')}`;
    const who = account ? { userId: account.id } : { email };
    try {
      await this.allow(accountKey, accountPolicy);
    } catch (error) {
      await this.db.transaction((tx) => recordLogin(tx, 'throttled', 'password', client, who));
      throw error;
    }

    const correct = await this.passwords.matches(password, account?.password_hash);
    if (!account || !correct) {
      const outcome = account ? 'bad_password' : 'unknown_user';
      await this.db.transaction((tx) => recordLogin(tx, outcome, 'password', client, who));
      throw new AppError('invalid_credentials');
    }
    await Promise.all([this.limiter.reset(accountKey), this.limiter.refund(addressKey)]);
    if (account.password_hash && this.passwords.isOutdated(account.password_hash)) {
      const password_hash = await this.passwords.hash(password);
      await this.db.transaction((tx) =>
        tx
          .updateTable('identity.password_credentials')
          .set({ password_hash })
          .where('user_id', '=', account.id)
          .execute(),
      );
    }
    return await this.afterFirstStep(account.id, client, 'password');
  }

  /** Called when a password or an OAuth provider has confirmed who this is. Asks for a second step if set up. */
  async afterFirstStep(userId: string, client: Client, method: SignInMethod): Promise<SignInOutcome> {
    const result = await this.db.transaction(async (tx) => {
      if (!(await this.isActive(tx, userId))) {
        await recordLogin(tx, 'suspended', method, client, { userId });
        return 'suspended';
      }
      if (!(await this.secondFactor.isEnabled(tx, userId))) {
        return await this.sessions.start(tx, userId, client, method, { secondFactor: 'not_set_up' });
      }
      if (await this.isTrusted(tx, userId, client)) {
        return await this.sessions.start(tx, userId, client, method, { secondFactor: 'trusted_device' });
      }
      return 'pending';
    });
    if (result === 'suspended') throw new AppError('forbidden', 'This account is suspended');
    if (result === 'pending')
      return { pending: this.keyring.seal({ userId, method }, 'mfa', pendingSeconds) };
    return { session: await this.sessions.issue(result) };
  }

  async withSecondFactor(
    pending: string,
    code: string,
    trustDevice: boolean,
    client: Client,
  ): Promise<IssuedSession> {
    const first = pendingSchema.safeParse(this.keyring.unseal(pending, 'mfa'));
    if (!first.success) throw new AppError('unauthenticated', 'Start signing in again');
    const { userId, method } = first.data;
    await this.secondFactor.limit(userId);
    const started = await this.db.transaction(async (tx) => {
      if (!(await this.isActive(tx, userId))) return null;
      if (!(await this.secondFactor.verify(tx, userId, code))) {
        await recordLogin(tx, 'mfa_failed', method, client, { userId });
        return null;
      }
      return await this.sessions.start(tx, userId, client, method, { secondFactor: 'passed', trustDevice });
    });
    if (!started) throw new AppError('invalid_credentials');
    await this.secondFactor.succeeded(userId);
    return await this.sessions.issue(started);
  }

  /** Confirms it is still the same person. With two-step sign-in on, a password alone is not enough. */
  async reauthenticate(principal: Principal, proof: { password: string } | { code: string }): Promise<void> {
    const { userId, sessionId } = principal;
    const account = await this.db.transaction(async (tx) => ({
      mfa: await this.secondFactor.isEnabled(tx, userId),
      hash: (
        await tx
          .selectFrom('identity.password_credentials')
          .select('password_hash')
          .where('user_id', '=', userId)
          .executeTakeFirst()
      )?.password_hash,
    }));
    if (account.mfa !== 'code' in proof) {
      throw new AppError(
        'invalid_credentials',
        account.mfa ? 'Enter a code from your authenticator app' : undefined,
      );
    }
    let correct: boolean;
    if ('code' in proof) {
      await this.secondFactor.limit(userId);
      correct = await this.db.transaction((tx) => this.secondFactor.verify(tx, userId, proof.code));
      if (correct) await this.secondFactor.succeeded(userId);
    } else {
      await this.allow(`reauth:${userId}`, accountPolicy);
      correct = await this.passwords.matches(proof.password, account.hash);
      if (correct) await this.limiter.reset(`reauth:${userId}`);
    }
    if (!correct) throw new AppError('invalid_credentials');
    await this.db.transaction((tx) =>
      tx
        .updateTable('identity.sessions')
        .set({ authenticated_at: sql<Date>`now()` })
        .where('id', '=', sessionId)
        .execute(),
    );
  }

  private async allow(key: string, policy: typeof accountPolicy): Promise<void> {
    const wait = await this.limiter.attempt(key, policy);
    if (wait > 0) throw new AppError('rate_limited', undefined, undefined, wait);
  }

  private async isActive(tx: IdentityTx, userId: string): Promise<boolean> {
    const user = await tx
      .selectFrom('identity.users')
      .select('status')
      .where('id', '=', userId)
      .executeTakeFirst();
    return user?.status === 'active';
  }

  private async isTrusted(tx: IdentityTx, userId: string, client: Client): Promise<boolean> {
    if (!client.deviceToken) return false;
    const device = await tx
      .selectFrom('identity.devices')
      .select('id')
      .where('user_id', '=', userId)
      .where('token_hash', '=', deviceHash(userId, client.deviceToken))
      .where('mfa_trusted_until', '>', sql<Date>`now()`)
      .executeTakeFirst();
    return device !== undefined;
  }
}

/** One home or server usually controls a whole IPv6 /64, so its addresses count as one. */
export function addressGroup(ip: string): string {
  if (!ip.includes(':') || ip.startsWith('::ffff:')) return ip;
  const [head = '', tail] = ip.split('::');
  const start = head.split(':').filter(Boolean);
  const end = tail === undefined ? [] : tail.split(':').filter(Boolean);
  const zeros = tail === undefined ? 0 : 8 - start.length - end.length;
  return [...start, ...Array<string>(zeros).fill('0'), ...end].slice(0, 4).join(':');
}
