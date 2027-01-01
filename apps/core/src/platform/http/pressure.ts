import { RouteConfig } from '@nestjs/platform-fastify';
import type { FastifyInstance, FastifyRequest } from 'fastify';

import { tooMuchAtOnce } from '../errors/app-error.js';

declare module 'fastify' {
  interface FastifyContextConfig {
    canWait?: boolean;
  }
}

/** For what people can do without for a minute, such as reports. A busy server refuses it before anything else. */
export const CanWait = () => RouteConfig({ canWait: true });

/** Of what one server takes on at once: from where on reports are refused, and the most that one organization can fill. */
const share = { reports: 0.5, organization: 0.6 };

/**
 * Takes on only as many requests at once as one server can answer soon, and refuses the rest at once with a time to come
 * back. Without this they wait in line: soon everybody waits for many seconds, and much of the work is for people who
 * have already given up. The number in progress grows whatever is slow, be it our processor, the database or Redis.
 */
export function limitPressure(server: FastifyInstance, most: number): void {
  /** The organization in the address. Nobody has checked yet whether they belong to it, which takes milliseconds. */
  const inProgress = new Map<FastifyRequest, string | undefined>();
  const busyWith = new Map<string, number>();
  const count = (orgId: string | undefined, change: 1 | -1) => {
    if (orgId === undefined) return;
    const now = (busyWith.get(orgId) ?? 0) + change;
    if (now === 0) busyWith.delete(orgId);
    else busyWith.set(orgId, now);
  };

  server.addHook('onRequest', (request, _reply, done) => {
    const { config, url = '' } = request.routeOptions;
    // Never refused: the load balancer would send the same requests to fewer servers.
    if (url.startsWith('/health/')) {
      done();
      return;
    }
    const { orgId } = (request.params ?? {}) as { orgId?: string };
    const alone = orgId !== undefined && (busyWith.get(orgId) ?? 0) >= most * share.organization;
    if (alone || inProgress.size >= (config.canWait ? most * share.reports : most)) {
      done(tooMuchAtOnce(alone ? 'organization' : 'everybody'));
      return;
    }
    inProgress.set(request, orgId);
    count(orgId, 1);
    done();
  });
  // The answer is ready, so the work is done, even if the client has given up in the meantime. onResponse would not be
  // called then: each time, this server would lose a place for good, until it refused everything.
  server.addHook('onSend', (request, _reply, _payload, done) => {
    if (inProgress.has(request)) {
      count(inProgress.get(request), -1);
      inProgress.delete(request);
    }
    done();
  });
}
