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

/** A run of the assistant. It acts for the person who started it, with what that person may do right now. */
export interface RunAccess {
  runId: string;
  /** The one project it is about. null if it may look around. */
  projectId: string | null;
  tools: ReadonlySet<string>;
  access: OrgAccess;
}

/** Implemented by the AI gateway. */
export abstract class RunAuthenticator {
  /** Whether this is the secret that only the AI service and this API share. */
  abstract isAiService(secret: string): boolean;
  /** Returns null for anything that is not a valid token of a run whose person may still use the assistant. */
  abstract authenticateRun(token: string): Promise<RunAccess | null>;
}

declare module 'fastify' {
  interface FastifyRequest {
    principal?: Principal;
    access?: OrgAccess;
    run?: RunAccess;
  }
}

type Rule =
  | { kind: 'public' }
  | { kind: 'signed-in' }
  | { kind: 'org'; permission: OrgPermission }
  | { kind: 'ai-service' }
  | { kind: 'run'; tool: string };
const ruleKey = 'access-rule';

/** Opens a route to callers who are not signed in. Every use deserves a second look in review. */
export const Public = () => SetMetadata(ruleKey, { kind: 'public' } satisfies Rule);

/** For a person's own account. The use case must limit itself to @CurrentUser(). */
export const SignedIn = () =>
  applyDecorators(SetMetadata(ruleKey, { kind: 'signed-in' } satisfies Rule), ApiBearerAuth());

/** For a route under /orgs/:orgId. The caller must be a member whose role holds the permission. */
export const Requires = (permission: OrgPermission) =>
  applyDecorators(SetMetadata(ruleKey, { kind: 'org', permission } satisfies Rule), ApiBearerAuth());

/** For the AI service itself, such as reporting that a run has ended. People cannot call these. */
export const ForAiService = () => SetMetadata(ruleKey, { kind: 'ai-service' } satisfies Rule);

/** For a tool of the assistant. The run must have been given this tool, and the use case checks the person. */
export const ForRun = (tool: string) => SetMetadata(ruleKey, { kind: 'run', tool } satisfies Rule);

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

export const CurrentRun = createParamDecorator((_: unknown, context: ExecutionContext): RunAccess => {
  const { run } = context.switchToHttp().getRequest<FastifyRequest>();
  if (!run) throw new Error('@CurrentRun() needs @ForRun()');
  return run;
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
    private readonly runs: RunAuthenticator,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const rule = this.reflector.getAllAndOverride<Rule | undefined>(ruleKey, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (rule?.kind === 'public') return true;

    const request = context.switchToHttp().getRequest<FastifyRequest>();
    const token = /^Bearer (\S+)$/i.exec(request.headers.authorization ?? '')?.[1];
    if (rule?.kind === 'ai-service' || rule?.kind === 'run') return await this.admit(rule, request, token);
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

  /** Calls between our own services. */
  private async admit(
    rule: { kind: 'ai-service' } | { kind: 'run'; tool: string },
    request: FastifyRequest,
    token = '',
  ): Promise<boolean> {
    // They do not come through the load balancer, so whoever does looks for something that is not there.
    if (request.headers['x-forwarded-for'] !== undefined) throw new AppError('not_found');
    if (rule.kind === 'ai-service') {
      if (!this.runs.isAiService(token)) throw new AppError('unauthenticated');
      return true;
    }
    const run = await this.runs.authenticateRun(token);
    if (!run) throw new AppError('unauthenticated');
    const log = workContext.getStore();
    if (log) Object.assign(log, { userId: run.access.userId, orgId: run.access.orgId });
    trace.getActiveSpan()?.setAttribute('app.org_id', run.access.orgId);
    if (!run.tools.has(rule.tool)) throw new AppError('forbidden', 'This run was not given that tool');
    request.run = run;
    return true;
  }
}
