import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';

import { AttemptLimiter } from '../../../platform/cache/attempt-limiter.js';
import { sha256 } from '../../../platform/crypto/keyring.js';
import { IdentityDb, type IdentityTx } from '../../../platform/database/identity-db.js';
import { AppError } from '../../../platform/errors/app-error.js';
import { appendEvent } from '../../../platform/events/event.js';
import type { Principal } from '../../../platform/http/access.js';
import { Passwords } from '../infrastructure/passwords.js';
import type { Client } from './client.js';
import { Links } from './links.js';
import { requestEmail } from './notices.js';
import { addressGroup } from './sign-in.js';
import { Sessions, type IssuedSession } from './sessions.js';

/** Registration, passwords and the profile. */
@Injectable()
export class Accounts {
  constructor(
    private readonly db: IdentityDb,
    private readonly links: Links,
    private readonly passwords: Passwords,
    private readonly limiter: AttemptLimiter,
    private readonly sessions: Sessions,
  ) {}

  /**
   * Sends a link to finish registering. Name and password are asked for only after the link is opened, so
   * nobody can prepare an account on someone else's address. The caller learns nothing about whether the
   * address is registered; its owner is told by email.
   */
  async register(email: string, client: Client): Promise<void> {
    if (!(await this.mayEmail(email, client))) return;
    await this.db.transaction(async (tx) => {
      await tx
        .insertInto('identity.users')
        .values({ email, display_name: 'New user' })
        .onConflict((conflict) => conflict.expression(sql`lower(email)`).doNothing())
        .execute();
      const user = await this.find(tx, email);
      if (!user || user.status !== 'active') return;
      await this.sendWayIn(tx, user, 'already_registered');
    });
  }

  async forgotPassword(email: string, client: Client): Promise<void> {
    if (!(await this.mayEmail(email, client))) return;
    await this.db.transaction(async (tx) => {
      const user = await this.find(tx, email);
      if (!user || user.status !== 'active') return;
      await this.sendWayIn(tx, user, 'reset_password');
    });
  }

  async completeRegistration(
    input: { token: string; displayName: string; password: string },
    client: Client,
  ): Promise<IssuedSession> {
    await this.db.transaction((tx) => this.links.check(tx, input.token, 'verify_email'));
    await this.passwords.refuseIfLeaked(input.password);
    const password_hash = await this.passwords.hash(input.password);
    const started = await this.db.transaction(async (tx) => {
      const userId = await this.links.consume(tx, input.token, 'verify_email');
      const user = await tx
        .updateTable('identity.users')
        .set({ display_name: input.displayName, email_verified_at: sql<Date>`now()` })
        .where('id', '=', userId)
        .where('email_verified_at', 'is', null)
        .where('status', '=', 'active')
        .returning('id')
        .executeTakeFirst();
      if (!user) throw new AppError('invalid_link');
      await tx
        .insertInto('identity.password_credentials')
        .values({ user_id: userId, password_hash })
        .execute();
      await appendEvent(tx, {
        type: 'user.registered',
        orgId: null,
        aggregateId: userId,
        payload: { method: 'password' },
      });
      return await this.sessions.start(tx, userId, client, 'password', { secondFactor: 'not_set_up' });
    });
    return await this.sessions.issue(started);
  }

  /** Signs out everywhere, because the old password may be in someone else's hands. */
  async resetPassword(token: string, password: string): Promise<void> {
    await this.db.transaction((tx) => this.links.check(tx, token, 'reset_password'));
    await this.passwords.refuseIfLeaked(password);
    const password_hash = await this.passwords.hash(password);
    const ended = await this.db.transaction(async (tx) => {
      const userId = await this.links.consume(tx, token, 'reset_password');
      await this.savePassword(tx, userId, password_hash);
      return await this.sessions.revokeIn(tx, userId, 'password_change');
    });
    await this.sessions.forget(ended);
  }

  /** Also adds a first password for someone who has signed in only through a provider. */
  async changePassword(principal: Principal, password: string): Promise<void> {
    await this.sessions.requireFreshProof(principal);
    await this.passwords.refuseIfLeaked(password);
    const password_hash = await this.passwords.hash(password);
    const ended = await this.db.transaction(async (tx) => {
      await this.savePassword(tx, principal.userId, password_hash);
      return await this.sessions.revokeIn(tx, principal.userId, 'password_change', {
        except: principal.sessionId,
      });
    });
    await this.sessions.forget(ended);
  }

  async profile(userId: string) {
    return await this.db.transaction(async (tx) => {
      const user = await tx
        .selectFrom('identity.users as u')
        .select((eb) => [
          'u.id',
          'u.email',
          'u.display_name',
          eb
            .exists(
              eb
                .selectFrom('identity.password_credentials as p')
                .select('p.user_id')
                .whereRef('p.user_id', '=', 'u.id'),
            )
            .as('has_password'),
          eb
            .exists(
              eb
                .selectFrom('identity.mfa_factors as f')
                .select('f.id')
                .whereRef('f.user_id', '=', 'u.id')
                .where('f.confirmed_at', 'is not', null),
            )
            .as('mfa_enabled'),
          eb
            .selectFrom('identity.recovery_codes as c')
            .select((count) => count.fn.countAll<string>().as('n'))
            .whereRef('c.user_id', '=', 'u.id')
            .where('c.used_at', 'is', null)
            .as('codes_left'),
        ])
        .where('u.id', '=', userId)
        .executeTakeFirstOrThrow();
      const identities = await tx
        .selectFrom('identity.external_identities')
        .select('provider')
        .distinct()
        .where('user_id', '=', userId)
        .execute();
      return { ...user, identities: identities.map((row) => row.provider) };
    });
  }

  async rename(userId: string, displayName: string): Promise<void> {
    await this.db.transaction((tx) =>
      tx.updateTable('identity.users').set({ display_name: displayName }).where('id', '=', userId).execute(),
    );
  }

  private async savePassword(tx: IdentityTx, userId: string, password_hash: string): Promise<void> {
    await tx
      .insertInto('identity.password_credentials')
      .values({ user_id: userId, password_hash })
      .onConflict((conflict) =>
        conflict.column('user_id').doUpdateSet({ password_hash, changed_at: sql<Date>`now()` }),
      )
      .execute();
    await tx
      .updateTable('identity.devices')
      .set({ mfa_trusted_until: null })
      .where('user_id', '=', userId)
      .execute();
    await this.links.cancel(tx, userId, 'reset_password');
    await requestEmail(tx, userId, 'password_changed');
  }

  private async find(tx: IdentityTx, email: string) {
    return await tx
      .selectFrom('identity.users')
      .select(['id', 'email_verified_at', 'status'])
      .where(sql`lower(email)`, '=', email)
      .executeTakeFirst();
  }

  /** An unfinished registration gets its registration link again, whichever form was used. */
  private async sendWayIn(
    tx: IdentityTx,
    user: { id: string; email_verified_at: Date | null },
    ifRegistered: 'already_registered' | 'reset_password',
  ): Promise<void> {
    if (!user.email_verified_at) {
      const linkId = await this.links.create(tx, user.id, 'verify_email');
      await requestEmail(tx, user.id, 'complete_registration', { linkId });
    } else if (ifRegistered === 'reset_password') {
      const linkId = await this.links.create(tx, user.id, 'reset_password');
      await requestEmail(tx, user.id, 'reset_password', { linkId });
    } else {
      await requestEmail(tx, user.id, 'already_registered');
    }
  }

  /**
   * Stops our forms from flooding a mailbox. By sender it is an error they can see. By recipient it is silent,
   * because an error would tell a stranger that someone else asked for the same address.
   */
  private async mayEmail(email: string, client: Client): Promise<boolean> {
    const sender = await this.limiter.attempt(`email-from:${addressGroup(client.ip)}`, {
      free: 20,
      baseSeconds: 60,
      maxSeconds: 3600,
      forgetSeconds: 3600,
    });
    if (sender > 0) throw new AppError('rate_limited', undefined, undefined, sender);
    const recipient = await this.limiter.attempt(`email-to:${sha256(email).toString('base64url')}`, {
      free: 3,
      baseSeconds: 60,
      maxSeconds: 3600,
      forgetSeconds: 3600,
    });
    return recipient === 0;
  }
}
