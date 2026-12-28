import { createHash, timingSafeEqual } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import type { OAuthProviderName } from '@saas/contracts';
import { sql } from 'kysely';
import { z } from 'zod';

import { Keyring, randomToken, sha256 } from '../../../platform/crypto/keyring.js';
import { IdentityDb } from '../../../platform/database/identity-db.js';
import { AppError } from '../../../platform/errors/app-error.js';
import { appendEvent } from '../../../platform/events/event.js';
import type { Principal } from '../../../platform/http/access.js';
import { LOGGER, type Logger } from '../../../platform/logging/logger.js';
import { IDENTITY_CONFIG, type IdentityConfig } from '../identity.config.js';
import {
  OAUTH_PROVIDERS,
  type ExternalUser,
  type OAuthProvider,
  type OAuthProviders,
} from '../infrastructure/oauth-providers.js';
import type { Client } from './client.js';
import { Links } from './links.js';
import { requestEmail } from './notices.js';
import { Sessions } from './sessions.js';
import { SignIn, type SignInOutcome } from './sign-in.js';

export const flowSeconds = 10 * 60;
const flowSchema = z.object({
  provider: z.enum(['google', 'github']),
  state: z.string(),
  codeVerifier: z.string(),
  nonce: z.string(),
  /** Set when a signed-in person is adding a provider to their account. */
  linkTo: z.uuid().optional(),
});

/** Shown to the web app in the address it returns to. */
type Problem = 'cancelled' | 'failed' | 'email_not_verified' | 'account_exists' | 'already_linked';
export type OAuthResult = SignInOutcome | { linked: true } | { problem: Problem };

@Injectable()
export class OAuth {
  constructor(
    @Inject(OAUTH_PROVIDERS) private readonly providers: OAuthProviders,
    @Inject(IDENTITY_CONFIG) private readonly config: IdentityConfig,
    @Inject(LOGGER) private readonly logger: Logger,
    private readonly db: IdentityDb,
    private readonly keyring: Keyring,
    private readonly signIn: SignIn,
    private readonly sessions: Sessions,
    private readonly links: Links,
  ) {}

  offered(): OAuthProviderName[] {
    return Object.keys(this.providers) as OAuthProviderName[];
  }

  /** The flow's secrets go into a sealed cookie, which ties the callback to the browser that started it. */
  begin(name: OAuthProviderName, linkTo?: string): { url: string; flow: string } {
    const provider = this.provider(name);
    const [state, codeVerifier, nonce] = [randomToken(), randomToken(), randomToken()];
    const url = provider.authorizationUrl({
      redirectUri: this.redirectUri(name),
      state,
      nonce,
      codeChallenge: createHash('sha256').update(codeVerifier).digest('base64url'),
    });
    const flow = { provider: name, state, codeVerifier, nonce, ...(linkTo && { linkTo }) };
    return { url, flow: this.keyring.seal(flow, 'oauth', flowSeconds) };
  }

  async beginLink(principal: Principal, name: OAuthProviderName): Promise<{ url: string; flow: string }> {
    await this.sessions.requireFreshProof(principal);
    return this.begin(name, principal.userId);
  }

  async finish(
    name: OAuthProviderName,
    answer: { code?: string | undefined; state?: string | undefined },
    sealedFlow: string | null,
    client: Client,
  ): Promise<OAuthResult> {
    const provider = this.provider(name);
    const flow = flowSchema.safeParse(this.keyring.unseal(sealedFlow ?? '', 'oauth'));
    if (!flow.success || flow.data.provider !== name || !sameText(flow.data.state, answer.state ?? '')) {
      return { problem: 'failed' };
    }
    if (!answer.code) return { problem: 'cancelled' };

    let external: ExternalUser;
    try {
      const { codeVerifier, nonce } = flow.data;
      external = await provider.identify({
        code: answer.code,
        codeVerifier,
        nonce,
        redirectUri: this.redirectUri(name),
      });
    } catch (err) {
      this.logger.warn({ err, provider: name }, 'oauth sign-in failed');
      return { problem: 'failed' };
    }
    if (flow.data.linkTo) return await this.link(name, external, flow.data.linkTo);
    const user = await this.findOrCreate(name, external);
    return 'problem' in user ? user : await this.signIn.afterFirstStep(user.id, client, name);
  }

  async unlink(principal: Principal, name: OAuthProviderName): Promise<void> {
    const { userId } = principal;
    await this.db.transaction(async (tx) => {
      await this.sessions.requireRecentProof(tx, principal);
      // Locked, so two requests cannot each remove what the other counted as the remaining way in.
      await tx.selectFrom('identity.users').select('id').where('id', '=', userId).forUpdate().execute();
      const removed = await tx
        .deleteFrom('identity.external_identities')
        .where('user_id', '=', userId)
        .where('provider', '=', name)
        .executeTakeFirst();
      if (removed.numDeletedRows === 0n) throw new AppError('not_found');
      const password = await tx
        .selectFrom('identity.password_credentials')
        .select('user_id')
        .where('user_id', '=', userId)
        .executeTakeFirst();
      const other = await tx
        .selectFrom('identity.external_identities')
        .select('id')
        .where('user_id', '=', userId)
        .executeTakeFirst();
      if (!password && !other)
        throw new AppError('rule_violated', 'Set a password first, or you could not sign in again');
    });
  }

  private async findOrCreate(
    name: OAuthProviderName,
    external: ExternalUser,
  ): Promise<{ id: string } | { problem: Problem }> {
    return await this.db.transaction(async (tx) => {
      const linked = await tx
        .selectFrom('identity.external_identities')
        .select('user_id as id')
        .where('provider', '=', name)
        .where('subject', '=', external.subject)
        .executeTakeFirst();
      if (linked) return linked;
      const email = external.verifiedEmail;
      if (!email) return { problem: 'email_not_verified' };

      const displayName = external.name.trim().slice(0, 100) || 'New user';
      // Creates the user, or takes over a registration that nobody finished. It has no password or data yet.
      const user = await tx
        .insertInto('identity.users')
        .values({ email, display_name: displayName, email_verified_at: sql<Date>`now()` })
        .onConflict((conflict) =>
          conflict
            .expression(sql`lower(email)`)
            .doUpdateSet({ display_name: displayName, email_verified_at: sql<Date>`now()` })
            .where('identity.users.email_verified_at', 'is', null)
            .where('identity.users.status', '=', 'active'),
        )
        .returning('id')
        .executeTakeFirst();
      // Someone has this address already. Linking by email alone would hand their account to whoever controls
      // the provider account, so they must sign in first and add the provider themselves.
      if (!user) return { problem: 'account_exists' };
      await this.links.cancel(tx, user.id, 'verify_email');
      await tx
        .insertInto('identity.external_identities')
        .values({ user_id: user.id, provider: name, subject: external.subject, email })
        .execute();
      await appendEvent(tx, {
        type: 'user.registered',
        orgId: null,
        aggregateId: user.id,
        payload: { method: name },
      });
      return user;
    });
  }

  private async link(name: OAuthProviderName, external: ExternalUser, userId: string): Promise<OAuthResult> {
    return await this.db.transaction(async (tx) => {
      const added = await tx
        .insertInto('identity.external_identities')
        .values({ user_id: userId, provider: name, subject: external.subject, email: external.verifiedEmail })
        .onConflict((conflict) => conflict.columns(['provider', 'subject']).doNothing())
        .returning('id')
        .executeTakeFirst();
      if (!added) return { problem: 'already_linked' as const };
      await requestEmail(tx, userId, 'identity_linked', { device: name });
      return { linked: true as const };
    });
  }

  private provider(name: OAuthProviderName): OAuthProvider {
    const provider = this.providers[name];
    if (!provider) throw new AppError('not_found', 'This way of signing in is not available');
    return provider;
  }

  private redirectUri(name: OAuthProviderName): string {
    return `${this.config.API_URL}/v1/auth/oauth/${name}/callback`;
  }
}

function sameText(a: string, b: string): boolean {
  return timingSafeEqual(sha256(a), sha256(b)); // hashed, because the lengths must match
}
