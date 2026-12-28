import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import type {
  AiFeature,
  AiRun,
  AiUsage,
  Assistant,
  ConversationDetail,
  PageQuery,
  StartedRun,
  StartRun,
} from '@saas/contracts';
import { sql } from 'kysely';

import { CoreDb, type TenantTx } from '../../../platform/database/core-db.js';
import { AppError } from '../../../platform/errors/app-error.js';
import { appendEvent } from '../../../platform/events/event.js';
import type { OrgAccess } from '../../../platform/http/access.js';
import { requireInProject } from '../../access/index.js';
import { chargedFor, features, microsPerCredit } from '../domain/features.js';
import { AiService, type RunState } from '../infrastructure/ai-service.js';
import { extend, readSpent, release, reserve, settle, spent, thisMonth } from './credits.js';

export const runChanged = 'ai.run_changed';
const over: readonly string[] = ['succeeded', 'failed', 'cancelled'];
const failedToStart: RunState = { status: 'failed', costMicros: 0, errorCode: 'unavailable' };

/** Asks the AI service to do something, and keeps the credits right. */
@Injectable()
export class AiRequests {
  constructor(
    private readonly db: CoreDb,
    private readonly ai: AiService,
  ) {}

  async overview(access: OrgAccess): Promise<Assistant> {
    return await this.db.tenant(access, async (tx) => {
      const { ai_enabled: enabled, ai_member_credits_per_month: memberLimit } = await readSettings(
        tx,
        access,
      );
      const { rows } = await sql<{ day: string }>`
        select (date_trunc('month', now() at time zone 'UTC') + interval '1 month')::date::text as day`.execute(
        tx,
      );
      return {
        available: this.ai.available,
        enabled,
        credits: {
          ...(await readSpent(tx, access.orgId, access.userId)),
          memberLimit,
          renewsOn: rows[0]?.day ?? '',
        },
      };
    });
  }

  /** Answers at once with the ID. What comes of it is read from the conversation. */
  async start(access: OrgAccess, input: StartRun): Promise<StartedRun> {
    if (!this.ai.available) throw new AppError('unavailable', 'This installation has no assistant');
    const { orgId, userId } = access;
    const { feature } = input;
    const projectId = 'projectId' in input ? (input.projectId ?? null) : null;
    const earlier = feature === 'chat' ? input.conversationId : undefined;
    const conversationId = earlier ?? randomUUID();

    const { id, credits } = await this.db.tenant(access, async (tx) => {
      const { ai_enabled: enabled, ai_member_credits_per_month: limit } = await readSettings(tx, access);
      if (!enabled) throw new AppError('rule_violated', 'This organization has turned the assistant off');
      if (projectId) await requireInProject(tx, access, projectId, features[feature].needs);
      const credits = await reserve(tx, { orgId, userId, feature }, limit);
      const { id } = await tx
        .insertInto('ai_requests')
        .values({
          org_id: orgId,
          user_id: userId,
          conversation_id: conversationId,
          project_id: projectId,
          feature,
          reserved_credits: credits,
        })
        .returning('id')
        .executeTakeFirstOrThrow();
      return { id, credits };
    });
    try {
      await this.ai.createRun(orgId, id, {
        ...{ userId, conversationId, isNew: earlier === undefined, projectId, feature },
        input: {
          ...('text' in input && { text: input.text }),
          ...('days' in input && { days: input.days }),
        },
        maxCostMicros: credits * microsPerCredit,
      });
    } catch (error) {
      // If it was created after all, it will be told that it is over when it asks for its token.
      await this.apply(orgId, id, failedToStart);
      throw error;
    }
    return { id, conversationId };
  }

  async cancel(access: OrgAccess, runId: string): Promise<void> {
    const { orgId } = access;
    await this.db.tenant(access, (tx) => requireOwn(tx, access, runId));
    await this.apply(orgId, runId, await this.ai.cancelRun(orgId, runId));
  }

  /**
   * Takes over how a run is going. Can be told the same thing twice, and ignores news about a run that is over,
   * because its credits are settled.
   */
  async apply(orgId: string, runId: string, state: RunState): Promise<void> {
    await this.db.tenant({ orgId, userId: null }, async (tx) => {
      const run = await tx
        .selectFrom('ai_requests')
        .select(['user_id', 'conversation_id', 'status', 'reserved_credits', 'finished_at'])
        .select(sql<string>`month::text`.as('month'))
        .where('org_id', '=', orgId)
        .where('id', '=', runId)
        .forUpdate()
        .executeTakeFirst();
      if (!run) throw new AppError('not_found');
      if (run.finished_at) return;
      const ends = over.includes(state.status);
      const used = ends ? await settle(tx, orgId, run, state.costMicros, state.errorCode) : null;
      const waits = state.status === 'awaiting_approval';
      const kept = waits && (await release(tx, orgId, run, state.costMicros));
      await tx
        .updateTable('ai_requests')
        .set({
          status: state.status,
          cost_micros: String(state.costMicros),
          error_code: state.errorCode,
          ...(ends && { used_credits: used, finished_at: sql<Date>`now()` }),
          ...(kept && { reserved_credits: kept }),
        })
        .where('org_id', '=', orgId)
        .where('id', '=', runId)
        .execute();
      if (run.status === state.status) return;
      if (ends) {
        // Nothing is left to be told about the decision.
        await tx
          .updateTable('ai_proposals')
          .set({ status: 'expired' })
          .where('org_id', '=', orgId)
          .where('run_id', '=', runId)
          .where('status', '=', 'pending')
          .execute();
      }
      await appendEvent(tx, {
        type: runChanged,
        orgId,
        aggregateId: runId,
        payload: { status: state.status, recipientUserId: run.user_id },
      });
    });
  }

  /**
   * Before a run goes on after a decision. Returns the most it may cost from then on in total, or null if it has to
   * end here because too few credits are left.
   */
  async allowMore(orgId: string, runId: string): Promise<number | null> {
    return await this.db.tenant({ orgId, userId: null }, async (tx) => {
      const run = await tx
        .selectFrom('ai_requests')
        .select(['user_id', 'feature', 'reserved_credits', 'cost_micros'])
        .select([sql<string>`month::text`.as('month'), sql<boolean>`month = ${thisMonth}`.as('isThisMonth')])
        .where('org_id', '=', orgId)
        .where('id', '=', runId)
        .where('finished_at', 'is', null)
        .forUpdate()
        .executeTakeFirst();
      if (!run) return null;
      const { ai_member_credits_per_month: limit } = await readSettings(tx, { orgId });
      const feature = run.feature as AiFeature;
      const { credits, enough } = await extend(tx, orgId, { ...run, feature }, limit);
      await tx
        .updateTable('ai_requests')
        .set({ reserved_credits: credits })
        .where('org_id', '=', orgId)
        .where('id', '=', runId)
        .execute();
      return enough ? credits * microsPerCredit : null;
    });
  }

  async listConversations(access: OrgAccess, page: PageQuery) {
    return await this.ai.listConversations(access.orgId, access.userId, page);
  }

  async readConversation(access: OrgAccess, conversationId: string): Promise<ConversationDetail> {
    const { orgId, userId } = access;
    const { runs, ...conversation } = await this.ai.readConversation(orgId, userId, conversationId);
    const proposals = await this.db.tenant(access, (tx) =>
      tx
        .selectFrom('ai_proposals as p')
        .innerJoin('ai_requests as r', (join) =>
          join.onRef('r.org_id', '=', 'p.org_id').onRef('r.id', '=', 'p.run_id'),
        )
        .select(['p.id', 'p.run_id'])
        .where('p.org_id', '=', orgId)
        .where('r.user_id', '=', userId)
        .where('r.conversation_id', '=', conversationId)
        .orderBy('p.id')
        .execute(),
    );
    return {
      ...conversation,
      runs: runs.map(({ costMicros, errorCode, ...run }): AiRun => ({
        ...run,
        error: errorCode,
        credits: chargedFor(costMicros, errorCode),
        proposalIds: proposals.filter((proposal) => proposal.run_id === run.id).map(({ id }) => id),
      })),
    };
  }

  async deleteConversation(access: OrgAccess, conversationId: string): Promise<void> {
    const open = await this.db.tenant(access, (tx) =>
      tx
        .selectFrom('ai_requests')
        .select('id')
        .where('org_id', '=', access.orgId)
        .where('user_id', '=', access.userId)
        .where('conversation_id', '=', conversationId)
        .where('finished_at', 'is', null)
        .execute(),
    );
    // Nobody could read the answer any more, or decide about what it suggests.
    for (const { id } of open) await this.cancel(access, id);
    await this.ai.deleteConversation(access.orgId, access.userId, conversationId);
  }

  /** Who used how much this month, and for what. */
  async usage(access: OrgAccess): Promise<AiUsage> {
    return await this.db.tenant(access, async (tx) => {
      const totals = tx
        .selectFrom('ai_requests as r')
        .select([
          sql<number>`count(*)::int`.as('runs'),
          sql<number>`coalesce(sum(${spent}), 0)::int`.as('credits'),
        ])
        .where('r.org_id', '=', access.orgId)
        .where('r.month', '=', thisMonth);
      const people = await totals
        .innerJoin('identity.users as u', 'u.id', 'r.user_id')
        .select(['r.user_id', 'u.display_name'])
        .groupBy(['r.user_id', 'u.display_name'])
        .orderBy('credits', 'desc')
        .orderBy('r.user_id')
        .limit(100)
        .execute();
      const byFeature = await totals
        .select('r.feature')
        .groupBy('r.feature')
        .orderBy('credits', 'desc')
        .orderBy('r.feature')
        .execute();
      const { rows } = await sql<{ month: string }>`select ${thisMonth}::text as month`.execute(tx);
      return {
        month: rows[0]?.month ?? '',
        people: people.map(({ user_id: userId, display_name: displayName, runs, credits }) => ({
          person: { userId, displayName },
          runs,
          credits,
        })),
        features: byFeature.map((row) => ({ ...row, feature: row.feature as AiFeature })),
      };
    });
  }
}

async function readSettings(tx: TenantTx, { orgId }: Pick<OrgAccess, 'orgId'>) {
  return await tx
    .selectFrom('organizations')
    .select(['ai_enabled', 'ai_member_credits_per_month'])
    .where('id', '=', orgId)
    .executeTakeFirstOrThrow();
}

/** What someone asked the assistant is theirs alone, also towards administrators. */
export async function requireOwn(tx: TenantTx, { orgId, userId }: OrgAccess, runId: string): Promise<void> {
  const run = await tx
    .selectFrom('ai_requests')
    .select('id')
    .where('org_id', '=', orgId)
    .where('user_id', '=', userId)
    .where('id', '=', runId)
    .executeTakeFirst();
  if (!run) throw new AppError('not_found');
}
