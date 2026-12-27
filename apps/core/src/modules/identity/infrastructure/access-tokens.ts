import { createPublicKey } from 'node:crypto';

import { Inject, Injectable } from '@nestjs/common';
import { createLocalJWKSet, exportJWK, jwtVerify, SignJWT, type JSONWebKeySet } from 'jose';
import { z } from 'zod';

import { IDENTITY_CONFIG, type IdentityConfig } from '../identity.config.js';

export const accessTokenSeconds = 10 * 60;
const audience = 'saas-api';
const claims = z.object({ sub: z.uuid(), sid: z.uuid() });

/** Holds only who and which session. Roles change at any time, so they are looked up, not carried. */
@Injectable()
export class AccessTokens {
  readonly #publicKeys: Promise<JSONWebKeySet>;

  constructor(@Inject(IDENTITY_CONFIG) private readonly config: IdentityConfig) {
    this.#publicKeys = Promise.all(
      config.AUTH_SIGNING_KEYS.map(async ({ id, privateKey }) => ({
        ...(await exportJWK(createPublicKey(privateKey))),
        kid: id,
        alg: 'EdDSA',
        use: 'sig',
      })),
    ).then((keys) => ({ keys }));
  }

  publicKeys(): Promise<JSONWebKeySet> {
    return this.#publicKeys;
  }

  sign(userId: string, sessionId: string): Promise<string> {
    const [key] = this.config.AUTH_SIGNING_KEYS;
    return new SignJWT({ sid: sessionId })
      .setProtectedHeader({ alg: 'EdDSA', kid: key.id, typ: 'at+jwt' })
      .setSubject(userId)
      .setIssuer(this.config.API_URL)
      .setAudience(audience)
      .setIssuedAt()
      .setExpirationTime(`${accessTokenSeconds}s`)
      .sign(key.privateKey);
  }

  async verify(token: string): Promise<{ userId: string; sessionId: string } | null> {
    try {
      const { payload } = await jwtVerify(token, createLocalJWKSet(await this.#publicKeys), {
        // Named here, never taken from the token, which an attacker writes.
        algorithms: ['EdDSA'],
        issuer: this.config.API_URL,
        audience,
        typ: 'at+jwt',
        requiredClaims: ['exp', 'iat'],
      });
      const { sub, sid } = claims.parse(payload);
      return { userId: sub, sessionId: sid };
    } catch {
      return null;
    }
  }
}
