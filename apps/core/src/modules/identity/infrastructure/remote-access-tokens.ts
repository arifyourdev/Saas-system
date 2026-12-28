import { createRemoteJWKSet, errors, type JWTVerifyGetKey } from 'jose';
import { ZodError } from 'zod';

import { readAccessToken, type TokenOwner } from './access-tokens.js';

/** Checks access tokens in a process that cannot make them, with the public keys that the API publishes. */
export class RemoteAccessTokens {
  readonly #keys: JWTVerifyGetKey;
  readonly #issuer: string;

  constructor(options: { keysUrl: string; issuer: string }) {
    // Kept for ten minutes, so a key that was withdrawn stops working. An unknown key is looked up at once, but
    // at most every 30 seconds, or invented key IDs could be used to flood the API.
    this.#keys = createRemoteJWKSet(new URL(options.keysUrl), { timeoutDuration: 3_000 });
    this.#issuer = options.issuer;
  }

  /** Null for a bad token. Throws when the keys cannot be read, which says nothing about the token. */
  async verify(token: string): Promise<TokenOwner | null> {
    try {
      return await readAccessToken(token, this.#keys, this.#issuer);
    } catch (error) {
      if (error instanceof ZodError || isAboutToken(error)) return null;
      throw error;
    }
  }
}

const isAboutToken = (error: unknown): boolean =>
  error instanceof errors.JOSEError &&
  // Its plain base class reports an unexpected answer from the address of the keys.
  !['ERR_JOSE_GENERIC', 'ERR_JWKS_TIMEOUT', 'ERR_JWKS_INVALID'].includes(error.code);
