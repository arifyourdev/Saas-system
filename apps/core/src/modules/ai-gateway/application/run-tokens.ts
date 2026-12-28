import { createPublicKey, timingSafeEqual } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { createLocalJWKSet, exportJWK, jwtVerify, SignJWT, type JWTVerifyGetKey } from 'jose';
import { z } from 'zod';

import type { ApiConfig } from '../../../platform/config/config.js';
import { sha256 } from '../../../platform/crypto/keyring.js';
import { OrgAccessReader, type RunAccess, type RunAuthenticator } from '../../../platform/http/access.js';

/** Renewing asks again whether the person is still a member, so removing someone stops their runs within this time. */
export const runTokenSeconds = 5 * 60;
const audience = 'saas-ai-tools';
const typ = 'run+jwt';
const claims = z.object({
  sub: z.uuid(),
  org: z.uuid(),
  run: z.uuid(),
  project: z.uuid().nullable(),
  tools: z.array(z.string()),
});

export interface RunClaims {
  orgId: string;
  userId: string;
  runId: string;
  projectId: string | null;
  tools: readonly string[];
}

/**
 * Tokens that let one run use some tools for a few minutes. Another audience and type than access tokens have, so
 * neither can stand in for the other. They say who the run acts for; what that person may do is looked up each time.
 */
@Injectable()
export class RunTokens implements RunAuthenticator {
  readonly #keys: Promise<JWTVerifyGetKey>;
  readonly #secrets: Buffer[];

  constructor(
    private readonly config: Pick<ApiConfig, 'AUTH_SIGNING_KEYS' | 'API_URL' | 'AI_SERVICE_SECRETS'>,
    private readonly orgAccess: OrgAccessReader,
  ) {
    this.#secrets = (config.AI_SERVICE_SECRETS ?? []).map(sha256);
    this.#keys = Promise.all(
      config.AUTH_SIGNING_KEYS.map(async ({ id, privateKey }) => ({
        ...(await exportJWK(createPublicKey(privateKey))),
        kid: id,
        alg: 'EdDSA',
      })),
    ).then((keys) => createLocalJWKSet({ keys }));
  }

  isAiService(secret: string): boolean {
    const given = sha256(secret);
    // Every one is compared, and in the same time wherever they differ.
    return this.#secrets.filter((known) => timingSafeEqual(known, given)).length > 0;
  }

  sign({ orgId, userId, runId, projectId, tools }: RunClaims): Promise<string> {
    const [key] = this.config.AUTH_SIGNING_KEYS;
    return new SignJWT({ org: orgId, run: runId, project: projectId, tools: [...tools] })
      .setProtectedHeader({ alg: 'EdDSA', kid: key.id, typ })
      .setSubject(userId)
      .setIssuer(this.config.API_URL)
      .setAudience(audience)
      .setIssuedAt()
      .setExpirationTime(`${runTokenSeconds}s`)
      .sign(key.privateKey);
  }

  async authenticateRun(token: string): Promise<RunAccess | null> {
    const verified = await jwtVerify(token, await this.#keys, {
      algorithms: ['EdDSA'],
      issuer: this.config.API_URL,
      audience,
      typ,
      requiredClaims: ['exp', 'iat'],
    }).catch(() => null);
    const found = claims.safeParse(verified?.payload);
    if (!found.success) return null;
    const { sub: userId, org: orgId, run: runId, project: projectId, tools } = found.data;
    const access = await this.orgAccess.find(orgId, userId);
    // Every route about projects needs org.read, so the assistant does too.
    if (!access?.permissions.has('ai.use') || !access.permissions.has('org.read')) return null;
    return { runId, projectId, tools: new Set(tools), access };
  }
}
