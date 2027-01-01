import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';

import { Cache } from '../../../platform/cache/cache.js';
import { Keyring, randomToken, sha256 } from '../../../platform/crypto/keyring.js';
import { IdentityDb, type IdentityTx } from '../../../platform/database/identity-db.js';
import { keepPlan } from '../../../platform/database/prepared.js';
import { AppError } from '../../../platform/errors/app-error.js';
import { appendEvent } from '../../../platform/events/event.js';
import type { Authenticator, Principal } from '../../../platform/http/access.js';
import { deviceName } from '../domain/device-name.js';
import { AccessTokens, accessTokenSeconds } from '../infrastructure/access-tokens.js';
import type { Client, SignInMethod } from './client.js';
import { recordLogin } from './login-history.js';
import { requestEmail } from './notices.js';

const sessionDays = 30;
const cacheSeconds = 60;
/** Several tabs can refresh with the same token at once. Within this time that is not treated as theft. */
const graceSeconds = 10;
const recentMinutes = 10;

/** What the browser needs. The refresh and device tokens go into cookies, never into a response body. */
export interface IssuedSession {
  userId: string;
  sessionId: string;
  accessToken: string;
  expiresIn: number;
  refresh: { token: string; expiresAt: Date } | null;
  deviceToken: string | null;
}

type Revocation = 'sign_out' | 'user' | 'password_change' | 'token_reuse';
type StartedSession = Omit<IssuedSession, 'accessToken' | 'expiresIn'>;

@Injectable()
export class Sessions implements Authenticator {
  constructor(
    private readonly db: IdentityDb,
    private readonly tokens: AccessTokens,
    private readonly keyring: Keyring,
    private readonly cache: Cache,
  ) {}

  /** Opens a session after every sign-in step has passed. Call issue() once the transaction commits. */
  async start(
    tx: IdentityTx,
    userId: string,
    client: Client,
    method: SignInMethod,
    proof: { secondFactor: 'passed' | 'trusted_device' | 'not_set_up'; trustDevice?: boolean },
  ): Promise<StartedSession> {
    const deviceToken = client.deviceToken ?? randomToken();
    const known = await tx
      .selectFrom('identity.devices')
      .select((eb) => [eb.fn.countAll<string>().as('total')])
      .where('user_id', '=', userId)
      .executeTakeFirstOrThrow();
    const device = await tx
      .insertInto('identity.devices')
      .values({
        user_id: userId,
        token_hash: deviceHash(userId, deviceToken),
        name: deviceName(client.userAgent),
      })
      .onConflict((conflict) =>
        conflict
          .column('token_hash')
          .doUpdateSet({ last_seen_at: sql<Date>`now()`, name: deviceName(client.userAgent) }),
      )
      .returning(['id', 'name', sql<boolean>`xmax = 0`.as('is_new')])
      .executeTakeFirstOrThrow();
    if (proof.trustDevice) {
      await tx
        .updateTable('identity.devices')
        .set({ mfa_trusted_until: sql<Date>`now() + interval '30 days'` })
        .where('id', '=', device.id)
        .execute();
    }
    if (device.is_new && Number(known.total) > 0) {
      await requestEmail(tx, userId, 'new_device', { device: device.name });
    }

    const session = await tx
      .insertInto('identity.sessions')
      .values({
        user_id: userId,
        device_id: device.id,
        ip: client.ip,
        user_agent: client.userAgent,
        mfa_verified_at: proof.secondFactor === 'not_set_up' ? null : sql<Date>`now()`,
        authenticated_at: proof.secondFactor === 'trusted_device' ? null : sql<Date>`now()`,
        expires_at: sql<Date>`now() + make_interval(days => ${sessionDays})`,
      })
      .returning(['id', 'expires_at'])
      .executeTakeFirstOrThrow();
    const token = randomToken();
    await tx
      .insertInto('identity.refresh_tokens')
      .values({ session_id: session.id, token_hash: sha256(token), expires_at: session.expires_at })
      .execute();
    await recordLogin(tx, 'success', method, client, { userId });
    return { userId, sessionId: session.id, refresh: { token, expiresAt: session.expires_at }, deviceToken };
  }

  async issue(session: StartedSession): Promise<IssuedSession> {
    const accessToken = await this.tokens.sign(session.userId, session.sessionId);
    return { ...session, accessToken, expiresIn: accessTokenSeconds };
  }

  /** Swaps a refresh token for a new one. Presenting a used token ends the session: someone copied it. */
  async refresh(token: string, client: Client): Promise<IssuedSession> {
    const outcome = await this.db.transaction(async (tx) => {
      const current = await tx
        .selectFrom('identity.refresh_tokens as t')
        .innerJoin('identity.sessions as s', 's.id', 't.session_id')
        .innerJoin('identity.users as u', 'u.id', 's.user_id')
        .select(['t.id', 't.session_id', 's.user_id', 's.expires_at', 's.revoked_at', 'u.status'])
        .where('t.token_hash', '=', sha256(token))
        .where('s.expires_at', '>', sql<Date>`now()`)
        .forUpdate('s') // requests for one session take turns
        .executeTakeFirst();
      if (!current || current.revoked_at || current.status !== 'active') return null;

      // Read after taking the lock, or a parallel request's rotation would be missed.
      const state = await tx
        .selectFrom('identity.refresh_tokens as t')
        .leftJoin('identity.refresh_tokens as next', 'next.id', 't.replaced_by')
        .select([
          't.used_at',
          'next.token_hash as next_hash',
          'next.used_at as next_used_at',
          sql<boolean>`t.used_at > now() - make_interval(secs => ${graceSeconds})`.as('in_grace'),
        ])
        .where('t.id', '=', current.id)
        .executeTakeFirstOrThrow();
      const session = { userId: current.user_id, sessionId: current.session_id, deviceToken: null };
      // The successor is computed from the old token, so a repeated request can be given the same one.
      const successors = this.keyring.macs('refresh-token', token).map((mac) => mac.toString('base64url'));

      if (state.used_at) {
        if (!state.in_grace) {
          await this.revokeIn(tx, current.user_id, 'token_reuse', { only: current.session_id });
          await recordLogin(tx, 'token_reuse', 'refresh', client, { userId: current.user_id });
          await requestEmail(tx, current.user_id, 'session_stolen');
          return { stolen: current.session_id };
        }
        const next = successors.find((candidate) => state.next_hash?.equals(sha256(candidate)));
        // If the successor was used too, the browser already has a newer cookie. Leave that one alone.
        const refresh = next && !state.next_used_at ? { token: next, expiresAt: current.expires_at } : null;
        return { ...session, refresh };
      }

      const [next] = successors as [string];
      // Used first, linked after: only one unused token may exist for a session at any moment.
      await tx
        .updateTable('identity.refresh_tokens')
        .set({ used_at: sql<Date>`now()` })
        .where('id', '=', current.id)
        .execute();
      const created = await tx
        .insertInto('identity.refresh_tokens')
        .values({ session_id: current.session_id, token_hash: sha256(next), expires_at: current.expires_at })
        .returning('id')
        .executeTakeFirstOrThrow();
      await tx
        .updateTable('identity.refresh_tokens')
        .set({ replaced_by: created.id })
        .where('id', '=', current.id)
        .execute();
      await tx
        .updateTable('identity.sessions')
        .set({ last_seen_at: sql<Date>`now()`, ip: client.ip })
        .where('id', '=', current.session_id)
        .execute();
      return { ...session, refresh: { token: next, expiresAt: current.expires_at } };
    });
    if (!outcome) throw new AppError('unauthenticated');
    if ('stolen' in outcome) {
      await this.forget([outcome.stolen]);
      throw new AppError('unauthenticated');
    }
    return await this.issue(outcome);
  }

  /** Checks an access token and that its session still exists. Runs on every request, so it is cached. */
  async authenticate(accessToken: string): Promise<Principal | null> {
    const claims = await this.tokens.verify(accessToken);
    if (!claims) return null;
    const key = cacheKey(claims.sessionId);
    let state = await this.cache.get(key);
    if (!state) {
      const row = await this.db.transaction((tx) =>
        tx
          .selectFrom('identity.sessions as s')
          .modifyFront(keepPlan)
          .innerJoin('identity.users as u', 'u.id', 's.user_id')
          .select('s.mfa_verified_at')
          .where('s.id', '=', claims.sessionId)
          .where('s.user_id', '=', claims.userId)
          .where('s.revoked_at', 'is', null)
          .where('s.expires_at', '>', sql<Date>`now()`)
          .where('u.status', '=', 'active')
          .executeTakeFirst(),
      );
      state = !row ? 'ended' : row.mfa_verified_at ? 'mfa' : 'plain';
      await this.cache.setIfAbsent(key, state, cacheSeconds);
    }
    return state === 'ended' ? null : { ...claims, mfa: state === 'mfa' };
  }

  /** Ends sessions inside a transaction. Pass the result to forget() once it commits. */
  async revokeIn(
    tx: IdentityTx,
    userId: string,
    reason: Revocation,
    which: { only?: string; except?: string } = {},
  ): Promise<string[]> {
    let query = tx
      .updateTable('identity.sessions')
      .set({ revoked_at: sql<Date>`now()`, revoke_reason: reason })
      .where('user_id', '=', userId)
      .where('revoked_at', 'is', null);
    if (which.only) query = query.where('id', '=', which.only);
    if (which.except) query = query.where('id', '!=', which.except);
    const ids = (await query.returning('id').execute()).map((row) => row.id);
    if (ids.length > 0) {
      await appendEvent(tx, {
        type: 'session.revoked',
        orgId: null,
        aggregateId: userId,
        payload: { sessionIds: ids },
      });
    }
    return ids;
  }

  /** Overwrites what other requests may have cached, so access ends now rather than within a minute. */
  async forget(sessionIds: string[]): Promise<void> {
    await Promise.all(sessionIds.map((id) => this.cache.set(cacheKey(id), 'ended', accessTokenSeconds)));
  }

  async rememberMfa(sessionId: string, mfa: boolean): Promise<void> {
    await this.cache.set(cacheKey(sessionId), mfa ? 'mfa' : 'plain', cacheSeconds);
  }

  async end(
    userId: string,
    reason: Revocation,
    which: { only?: string; except?: string } = {},
  ): Promise<number> {
    const ids = await this.db.transaction((tx) => this.revokeIn(tx, userId, reason, which));
    await this.forget(ids);
    return ids.length;
  }

  /** Signing out needs only the cookie: the access token may have expired. */
  async signOut(refreshToken: string): Promise<void> {
    const session = await this.db.transaction((tx) =>
      tx
        .selectFrom('identity.refresh_tokens as t')
        .innerJoin('identity.sessions as s', 's.id', 't.session_id')
        .select(['s.id', 's.user_id'])
        .where('t.token_hash', '=', sha256(refreshToken))
        .executeTakeFirst(),
    );
    if (session) await this.end(session.user_id, 'sign_out', { only: session.id });
  }

  async list(userId: string) {
    return await this.db.transaction((tx) =>
      tx
        .selectFrom('identity.sessions as s')
        .leftJoin('identity.devices as d', 'd.id', 's.device_id')
        .select(['s.id', 's.ip', 's.created_at', 's.last_seen_at', 'd.name as device'])
        .where('s.user_id', '=', userId)
        .where('s.revoked_at', 'is', null)
        .where('s.expires_at', '>', sql<Date>`now()`)
        .orderBy('s.last_seen_at', 'desc')
        .limit(100)
        .execute(),
    );
  }

  async requireFreshProof(principal: Principal): Promise<void> {
    await this.db.transaction((tx) => this.requireRecentProof(tx, principal));
  }

  /** Guards changes that would let a borrowed or stolen session take over the account. */
  async requireRecentProof(tx: IdentityTx, principal: Principal): Promise<void> {
    const row = await tx
      .selectFrom('identity.sessions')
      .select('id')
      .where('id', '=', principal.sessionId)
      .where('revoked_at', 'is', null)
      .where('authenticated_at', '>', sql<Date>`now() - make_interval(mins => ${recentMinutes})`)
      .executeTakeFirst();
    if (!row) throw new AppError('reauthentication_required');
  }
}

const cacheKey = (sessionId: string): string => `session:${sessionId}`;

/** Includes the user, so one cookie recognises several people who share a browser, each separately. */
export const deviceHash = (userId: string, token: string): Buffer => sha256(`${userId}:${token}`);
