import { Injectable } from '@nestjs/common';

import type { TenantTx, Tx } from '../../../platform/database/core-db.js';
import { appendEvent, type DomainEvent, type EventConsumer } from '../../../platform/events/event.js';
import { canOpenProject } from '../../access/index.js';

/** A project led by someone who left has no lead, instead of one who never answers. */
@Injectable()
export class ReleaseLead implements EventConsumer {
  readonly name = 'release-lead';
  readonly eventTypes = ['member.removed'];

  async handle(anyTx: Tx, { orgId, aggregateId: userId }: DomainEvent): Promise<void> {
    if (!orgId) return;
    const tx = anyTx as TenantTx; // the event names an organization, so the transaction belongs to it
    const led = await tx
      .selectFrom('projects')
      .select('id')
      .where('org_id', '=', orgId)
      .where('lead_user_id', '=', userId)
      .where('deleted_at', 'is', null)
      .orderBy('id')
      .execute();
    for (const { id } of led) {
      // Invited back while this waited in the queue.
      if (await canOpenProject(tx, orgId, userId, id)) continue;
      await tx
        .updateTable('projects')
        .set({ lead_user_id: null })
        .where('org_id', '=', orgId)
        .where('id', '=', id)
        .execute();
      await appendEvent(tx, { type: 'project.updated', orgId, aggregateId: id, payload: {} });
    }
  }
}
