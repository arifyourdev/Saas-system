import {
  applyDecorators,
  createParamDecorator,
  Injectable,
  SetMetadata,
  type CanActivate,
  type ExecutionContext,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { ApiBearerAuth } from '@nestjs/swagger';
import { trace } from '@opentelemetry/api';
import type { OrgPermission, Permission } from '@saas/contracts';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';

import { workContext } from '../context/work-context.js';
import { AppError } from '../errors/app-error.js';

/** Who is calling, as proven by their access token and a live session. */
export interface Principal {
  userId: string;
  sessionId: string;
  /** Whether this session passed a second factor. */
  mfa: boolean;
}

/** What the caller may do in one organization. */
export interface OrgAccess {
  orgId: string;
  userId: string;
  roleId: string;
  roleName: string;
  permissions: ReadonlySet<Permission>;
  requiresMfa: boolean;
}

/** Implemented by the identity module. Returns null for anything that is not a valid, live sign-in. */
export abstract class Authenticator {
  abstract authenticate(token: string): Promise<Principal | null>;
  /** Throws unless this session proved who it is, by password or code, within the last few minutes. */
  abstract requireFreshProof(principal: Principal): Promise<void>;
}

/** Implemented by the access module. Returns null if the user is not an active member. */
export abstract class OrgAccessReader {
  abstract find(orgId: string, userId: string): Promise<OrgAccess | null>;
}

declare module 'fastify' {
  interface FastifyRequest {
    principal?: Principal;
    access?: OrgAccess;
  }
}

type Rule = { kind: 'public' } | { kind: 'signed-in' } | { kind: 'org'; permission: OrgPermission };
const ruleKey = 'access-rule';

/** Opens a route to callers who are not signed in. Every use deserves a second look in review. */
export const Public = () => SetMetadata(ruleKey, { kind: 'public' } satisfies Rule);

/** For a person's own account. The use case must limit itself to @CurrentUser(). */
export const SignedIn = () =>
  applyDecorators(SetMetadata(ruleKey, { kind: 'signed-in' } satisfies Rule), ApiBearerAuth());

/** For a route under /orgs/:orgId. The caller must be a member whose role holds the permission. */
export const Requires = (permission: OrgPermission) =>
  applyDecorators(SetMetadata(ruleKey, { kind: 'org', permission } satisfies Rule), ApiBearerAuth());

const freshProofKey = 'access-fresh-proof';
/** For what cannot be undone. Add it to @Requires(), so that an unattended or stolen session is not enough. */
export const RequiresFreshProof = () => SetMetadata(freshProofKey, true);

export const CurrentUser = createParamDecorator((_: unknown, context: ExecutionContext): Principal => {
  const { principal } = context.switchToHttp().getRequest<FastifyRequest>();
  if (!principal) throw new Error('@CurrentUser() needs @SignedIn() or @Requires()');
  return principal;
});

export const CurrentAccess = createParamDecorator((_: unknown, context: ExecutionContext): OrgAccess => {
  const { access } = context.switchToHttp().getRequest<FastifyRequest>();
  if (!access) throw new Error('@CurrentAccess() needs @Requires()');
  return access;
});

const orgParams = z.object({ orgId: z.uuid() });

/**
 * Runs before every handler. A route that declares no rule stays closed, so forgetting access control gives
 * an error, not a leak.
 */
@Injectable()
export class AccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly authenticator: Authenticator,
    private readonly orgAccess: OrgAccessReader,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const rule = this.reflector.getAllAndOverride<Rule | undefined>(ruleKey, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (rule?.kind === 'public') return true;

    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const token = /^Bearer (\S+)$/i.exec(request.headers.authorization ?? '')?.[1];
    const principal = token ? await this.authenticator.authenticate(token) : null;
    if (!principal) throw new AppError('unauthenticated');
    if (!rule)
      throw new Error(`${context.getClass().name}.${context.getHandler().name} declares no access rule`);
    request.principal = principal;
    const log = workContext.getStore();
    if (log) log.userId = principal.userId;
    if (rule.kind === 'signed-in') return true;

    // Someone who is not a member gets the same answer as for an organization that does not exist.
    const params = orgParams.safeParse(request.params);
    const access = params.success ? await this.orgAccess.find(params.data.orgId, principal.userId) : null;
    if (!access) throw new AppError('not_found');
    if (log) log.orgId = access.orgId;
    // On traces and logs only. On metrics, thousands of organizations would create too many series.
    trace.getActiveSpan()?.setAttribute('app.org_id', access.orgId);
    if (access.requiresMfa && !principal.mfa) throw new AppError('mfa_required');
    if (!access.permissions.has(rule.permission)) throw new AppError('forbidden');
    if (this.reflector.get<boolean | undefined>(freshProofKey, context.getHandler())) {
      await this.authenticator.requireFreshProof(principal);
    }
    request.access = access;
    return true;
  }
}
