import { createHash } from 'node:crypto';

import {
  Inject,
  Injectable,
  type CallHandler,
  type ExecutionContext,
  type NestInterceptor,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { sql, type RawBuilder } from 'kysely';
import { from, lastValueFrom, type Observable } from 'rxjs';

import { CoreDb } from '../database/core-db.js';
import { requestClaim, type RequestClaim } from '../database/request-claim.js';
import { AppError } from '../errors/app-error.js';
import { LOGGER, type Logger } from '../logging/logger.js';
import { readIdempotencyKey } from './idempotency-key.js';

/** Twice the longest a request may run. After this, an attempt without a result is taken to be dead. */
const abandonedSeconds = 60;
/** Far longer than saving an answer takes. */
const savingSeconds = 5;

interface SavedResponse {
  status: number;
  body: unknown;
}

/**
 * Makes retrying a POST safe. A client that lost the answer sends the same Idempotency-Key again and gets the
 * first answer, instead of a second project or a second invitation. Works on routes under an organization;
 * other methods can be repeated as they are. Runs after the access check, so an old answer is never shown to
 * someone who has since lost access.
 */
@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(
    private readonly db: CoreDb,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const http = context.switchToHttp();
    const request = http.getRequest<FastifyRequest>();
    if (request.method !== 'POST' || !request.access) return next.handle();
    const key = readIdempotencyKey(request);
    if (key === undefined) return next.handle();
    return from(this.once(key, request, http.getResponse<FastifyReply>(), request.access, next));
  }

  private async once(
    key: string,
    request: FastifyRequest,
    reply: FastifyReply,
    { orgId, userId }: { orgId: string; userId: string },
    next: CallHandler,
  ): Promise<unknown> {
    const hash = createHash('sha256')
      .update(JSON.stringify([request.url, request.body ?? null]))
      .digest();
    const claimed = await this.claim(key, hash, { orgId, userId });
    if ('status' in claimed) {
      void reply.status(claimed.status).header('idempotency-replayed', 'true');
      return claimed.body;
    }
    let body: unknown;
    try {
      body = await requestClaim.run(claimed, () => lastValueFrom(next.handle()));
    } catch (error) {
      // Freed so that the client can try again, unless something was already changed: that is not safe to repeat.
      await this.update(
        claimed,
        sql`expires_at = case when applied_at is null then now() else expires_at end`,
      );
      throw error;
    }
    await this.update(
      claimed,
      sql`response_status = ${reply.statusCode}, response_body = ${JSON.stringify(body ?? null)}::jsonb`,
    );
    return body;
  }

  /** Reserves the key for this attempt, or returns what an earlier one answered. */
  private async claim(
    key: string,
    hash: Buffer,
    scope: { orgId: string; userId: string },
  ): Promise<RequestClaim | SavedResponse> {
    return await this.db.tenant(scope, async (tx) => {
      // Taking over gives the row a new ID, which is how a slow first attempt finds out that it lost the key.
      const { rows } = await sql<{ id: string }>`
        insert into core.idempotency_keys as k (user_id, org_id, key, request_hash)
        values (${scope.userId}, ${scope.orgId}, ${key}, ${hash})
        on conflict (user_id, org_id, key) do update
          set id = excluded.id, request_hash = excluded.request_hash, created_at = now(),
              expires_at = excluded.expires_at, applied_at = null, response_status = null, response_body = null
          where k.expires_at <= now()
            or (k.request_hash = excluded.request_hash and k.applied_at is null and k.response_status is null
                and k.created_at < now() - make_interval(secs => ${abandonedSeconds}))
        returning id`.execute(tx);
      if (rows[0]) return { id: rows[0].id, ...scope };

      const earlier = await tx
        .selectFrom('idempotency_keys')
        .select(['request_hash', 'response_status', 'response_body'])
        // Right after the change its answer is about to be saved, so that attempt still counts as running.
        .select(
          sql<boolean>`coalesce(applied_at < now() - make_interval(secs => ${savingSeconds}), false)`.as(
            'lost',
          ),
        )
        .where('org_id', '=', scope.orgId)
        .where('user_id', '=', scope.userId)
        .where('key', '=', key)
        .executeTakeFirstOrThrow();
      if (!earlier.request_hash.equals(hash)) throw new AppError('idempotency_key_reused');
      if (earlier.response_status !== null)
        return { status: earlier.response_status, body: earlier.response_body };
      if (earlier.lost) throw new AppError('already_applied', 'Reload to see the result');
      throw new AppError('request_in_progress', undefined, undefined, 1);
    });
  }

  private async update(claim: RequestClaim, change: RawBuilder<unknown>): Promise<void> {
    try {
      await this.db.tenant(claim, (tx) =>
        sql`update core.idempotency_keys set ${change} where id = ${claim.id}`.execute(tx),
      );
    } catch (err) {
      // The client still gets its answer. A retry will be told that the request went through or is running.
      this.logger.warn({ err }, 'could not update an idempotency key');
    }
  }
}
