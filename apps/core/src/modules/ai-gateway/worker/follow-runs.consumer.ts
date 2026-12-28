import { Injectable } from '@nestjs/common';

import { AppError } from '../../../platform/errors/app-error.js';
import type { DomainEvent, ExternalConsumer } from '../../../platform/events/event.js';
import { proposalDecided, Proposals } from '../application/proposals.js';
import { AiRequests } from '../application/requests.js';
import { AiService } from '../infrastructure/ai-service.js';

const checkDue = 'ai.check_due';

/** Keeps the core and the AI service in step: tells it about decisions, and asks after runs that went quiet. */
@Injectable()
export class FollowRuns implements ExternalConsumer {
  readonly name = 'ai-runs';
  readonly eventTypes = [proposalDecided, checkDue];

  constructor(
    private readonly ai: AiService,
    private readonly requests: AiRequests,
    private readonly proposals: Proposals,
  ) {}

  async deliver({ orgId, type, aggregateId: id }: DomainEvent): Promise<void> {
    if (!orgId || !this.ai.available) return;
    if (type === checkDue) {
      const state = await this.ai.readRun(orgId, id).catch(unlessGone);
      await this.requests.apply(
        orgId,
        id,
        state ?? { status: 'failed', costMicros: 0, errorCode: 'unavailable' },
      );
      return;
    }
    const decision = await this.proposals.describeDecision(orgId, id);
    if (!decision) return;
    const { runId, status, text } = decision;
    const maxCostMicros = await this.requests.allowMore(orgId, runId);
    const state = await this.ai
      .tellDecision(orgId, runId, { proposalId: id, status, text, maxCostMicros })
      .catch(unlessGone);
    if (state) await this.requests.apply(orgId, runId, state);
  }
}

/** The person can have deleted the conversation, and the run with it. */
function unlessGone(error: unknown): null {
  if (error instanceof AppError && error.code === 'not_found') return null;
  throw error;
}
