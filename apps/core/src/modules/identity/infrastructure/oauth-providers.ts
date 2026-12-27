import type { OAuthProviderName } from '@saas/contracts';
import { createRemoteJWKSet, jwtVerify } from 'jose';
import { z } from 'zod';

import type { IdentityConfig } from '../identity.config.js';

export interface ExternalUser {
  subject: string;
  /** null unless the provider says it has verified the address. */
  verifiedEmail: string | null;
  name: string;
}

export interface AuthorizationRequest {
  redirectUri: string;
  state: string;
  codeChallenge: string;
  nonce: string;
}

export interface OAuthProvider {
  authorizationUrl(request: AuthorizationRequest): string;
  /** Swaps the code for the user's identity. Throws if anything does not add up. */
  identify(exchange: {
    code: string;
    codeVerifier: string;
    redirectUri: string;
    nonce: string;
  }): Promise<ExternalUser>;
}

export type OAuthProviders = Partial<Record<OAuthProviderName, OAuthProvider>>;
export const OAUTH_PROVIDERS = Symbol('OAUTH_PROVIDERS');

interface Credentials {
  id: string;
  secret: string;
}

/** Only providers with credentials are offered. */
export function configuredProviders(config: IdentityConfig): OAuthProviders {
  const { GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET } = config;
  return {
    ...(GOOGLE_CLIENT_ID &&
      GOOGLE_CLIENT_SECRET && { google: google({ id: GOOGLE_CLIENT_ID, secret: GOOGLE_CLIENT_SECRET }) }),
    ...(GITHUB_CLIENT_ID &&
      GITHUB_CLIENT_SECRET && { github: github({ id: GITHUB_CLIENT_ID, secret: GITHUB_CLIENT_SECRET }) }),
  };
}

function authorizationUrl(
  base: string,
  client: Credentials,
  scope: string,
  request: AuthorizationRequest,
): string {
  const url = new URL(base);
  url.search = new URLSearchParams({
    response_type: 'code',
    client_id: client.id,
    redirect_uri: request.redirectUri,
    scope,
    state: request.state,
    nonce: request.nonce,
    code_challenge: request.codeChallenge,
    code_challenge_method: 'S256',
  }).toString();
  return url.href;
}

async function request<T extends z.ZodType>(schema: T, url: string, init: RequestInit): Promise<z.infer<T>> {
  const headers = {
    accept: 'application/json',
    'user-agent': 'saas-core',
    ...(init.headers as Record<string, string>),
  };
  const response = await fetch(url, {
    ...init,
    headers,
    redirect: 'error',
    signal: AbortSignal.timeout(10_000),
  });
  // The body can repeat the code or a token, so only the status is reported.
  if (!response.ok) throw new Error(`${new URL(url).host} answered ${response.status}`);
  return schema.parse(await response.json());
}

const form = (
  client: Credentials,
  exchange: { code: string; codeVerifier: string; redirectUri: string },
): RequestInit => ({
  method: 'POST',
  body: new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: client.id,
    client_secret: client.secret,
    code: exchange.code,
    code_verifier: exchange.codeVerifier,
    redirect_uri: exchange.redirectUri,
  }),
});

function google(client: Credentials): OAuthProvider {
  const keys = createRemoteJWKSet(new URL('https://www.googleapis.com/oauth2/v3/certs'));
  const claims = z.object({
    sub: z.string().min(1),
    nonce: z.string(),
    email: z.string().optional(),
    email_verified: z.boolean().optional(),
    name: z.string().optional(),
  });
  return {
    authorizationUrl: (request) =>
      authorizationUrl(
        'https://accounts.google.com/o/oauth2/v2/auth',
        client,
        'openid email profile',
        request,
      ),
    async identify(exchange) {
      const token = await request(
        z.object({ id_token: z.string() }),
        'https://oauth2.googleapis.com/token',
        form(client, exchange),
      );
      const { payload } = await jwtVerify(token.id_token, keys, {
        algorithms: ['RS256'],
        issuer: ['https://accounts.google.com', 'accounts.google.com'],
        audience: client.id,
      });
      const user = claims.parse(payload);
      if (user.nonce !== exchange.nonce) throw new Error('Google returned a token for another sign-in');
      return {
        subject: user.sub,
        verifiedEmail: user.email && user.email_verified ? user.email.toLowerCase() : null,
        name: user.name ?? '',
      };
    },
  };
}

function github(client: Credentials): OAuthProvider {
  const user = z.object({ id: z.number().int(), login: z.string(), name: z.string().nullish() });
  const emails = z.array(z.object({ email: z.string(), primary: z.boolean(), verified: z.boolean() }));
  return {
    authorizationUrl: (request) =>
      authorizationUrl('https://github.com/login/oauth/authorize', client, 'read:user user:email', request),
    async identify(exchange) {
      // GitHub reports a bad code with status 200 and no token, which the schema refuses.
      const { access_token } = await request(
        z.object({ access_token: z.string() }),
        'https://github.com/login/oauth/access_token',
        form(client, exchange),
      );
      const init = { headers: { authorization: `Bearer ${access_token}` } };
      const [profile, addresses] = await Promise.all([
        request(user, 'https://api.github.com/user', init),
        request(emails, 'https://api.github.com/user/emails', init),
      ]);
      const primary = addresses.find((address) => address.primary && address.verified);
      return {
        subject: String(profile.id), // the login name can be changed and reused by someone else
        verifiedEmail: primary?.email.toLowerCase() ?? null,
        name: profile.name ?? profile.login,
      };
    },
  };
}
