import { Injectable } from '@nestjs/common';
import { z } from 'zod';

import type { Tx } from '../../../platform/database/core-db.js';
import { appendEvent, type DomainEvent, type EventConsumer } from '../../../platform/events/event.js';
import { runChanged } from '../application/requests.js';

const changeSchema = z.object({ status: z.string() });

/** Whoever still looks at the conversation needs no message. The others get one after a while. */
@Injectable()
export class RemindOfProposal implements EventConsumer {
  readonly name = 'ai-proposal-reminder';
  readonly eventTypes = [runChanged];
  readonly delaySeconds = 120;

  async handle(tx: Tx, { orgId, aggregateId: runId, payload }: DomainEvent): Promise<void> {
    if (!orgId || changeSchema.parse(payload).status !== 'awaiting_approval') return;
    const waiting = await tx
      .selectFrom('ai_proposals as p')
      .innerJoin('ai_requests as r', (join) =>
        join.onRef('r.org_id', '=', 'p.org_id').onRef('r.id', '=', 'p.run_id'),
      )
      .select(['p.id', 'p.project_id', 'p.requested_by', 'r.conversation_id'])
      .where('p.org_id', '=', orgId)
      .where('p.run_id', '=', runId)
      .where('p.status', '=', 'pending')
      .orderBy('p.id', 'desc')
      .executeTakeFirst();
    if (!waiting) return;
    await appendEvent(tx, {
      type: 'ai.proposal_waiting',
      orgId,
      aggregateId: waiting.id,
      payload: {
        projectId: waiting.project_id,
        conversationId: waiting.conversation_id,
        recipientUserId: waiting.requested_by,
      },
    });
  }
}
