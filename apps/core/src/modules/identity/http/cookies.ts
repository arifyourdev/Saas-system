import { Inject, Injectable } from '@nestjs/common';
import type { CookieSerializeOptions } from '@fastify/cookie';
import type { FastifyReply, FastifyRequest } from 'fastify';

import type { Client } from '../application/client.js';
import type { IssuedSession } from '../application/sessions.js';
import { flowSeconds } from '../application/oauth.js';
import { pendingSeconds } from '../application/sign-in.js';
import { IDENTITY_CONFIG, type IdentityConfig } from '../identity.config.js';

type CookieName = 'refresh' | 'device' | 'mfa' | 'oauth';
const deviceDays = 400; // the longest that browsers allow

/** All cookies are invisible to scripts and sent only to the sign-in routes, so no other route sees them. */
@Injectable()
export class Cookies {
  readonly #secure: boolean;

  constructor(@Inject(IDENTITY_CONFIG) config: IdentityConfig) {
    this.#secure = config.API_URL.startsWith('https:');
  }

  read(request: FastifyRequest, name: CookieName): string | null {
    return request.cookies[this.name(name)] ?? null;
  }

  client(request: FastifyRequest): Client {
    const device = this.read(request, 'device');
    return {
      ip: request.ip,
      userAgent: request.headers['user-agent']?.slice(0, 500) ?? null,
      deviceToken: device?.length === 43 ? device : null,
    };
  }

  setSession(reply: FastifyReply, session: IssuedSession): void {
    if (session.refresh)
      this.set(reply, 'refresh', session.refresh.token, { expires: session.refresh.expiresAt });
    if (session.deviceToken) this.set(reply, 'device', session.deviceToken, { maxAge: deviceDays * 86_400 });
    this.clear(reply, 'mfa');
  }

  setPending(reply: FastifyReply, pending: string): void {
    this.set(reply, 'mfa', pending, { maxAge: pendingSeconds });
  }

  setOAuthFlow(reply: FastifyReply, flow: string): void {
    // The provider sends the browser back from another site, where a Strict cookie would be left out.
    this.set(reply, 'oauth', flow, { maxAge: flowSeconds, sameSite: 'lax' });
  }

  clear(reply: FastifyReply, name: CookieName): void {
    this.set(reply, name, '', { maxAge: 0 });
  }

  private set(reply: FastifyReply, name: CookieName, value: string, options: CookieSerializeOptions): void {
    void reply.setCookie(this.name(name), value, {
      path: '/v1/auth',
      httpOnly: true,
      secure: this.#secure,
      sameSite: 'strict',
      ...options,
    });
  }

  /** Browsers accept the prefix only over HTTPS, so another site on the domain cannot plant one over HTTP. */
  private name(name: CookieName): string {
    return this.#secure ? `__Secure-${name}` : name;
  }
}
