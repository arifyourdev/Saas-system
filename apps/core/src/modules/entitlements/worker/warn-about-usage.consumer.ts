import { Injectable } from '@nestjs/common';

import type { TenantTx, Tx } from '../../../platform/database/core-db.js';
import { appendEvent, type DomainEvent, type EventConsumer } from '../../../platform/events/event.js';
import { readRoom } from '../application/entitlements.js';

const warnFrom = 0.8;

/** Says in time that the storage is filling up, at most once a month. AI credits follow with the AI service. */
@Injectable()
export class WarnAboutUsage implements EventConsumer {
  readonly name = 'usage-warning';
  /** A smaller plan can also be the reason. */
  readonly eventTypes = ['file.ready', 'subscription.changed'];

  async handle(anyTx: Tx, { orgId }: DomainEvent): Promise<void> {
    if (!orgId) return;
    const tx = anyTx as TenantTx; // the event names an organization, so the transaction belongs to it
    const metric = 'storage_bytes';
    const { used, max } = await readRoom(tx, orgId, metric);
    if (max === null || used === 0 || used < max * warnFrom) return;
    const { numInsertedOrUpdatedRows } = await tx
      .insertInto('usage_warnings')
      .values({ org_id: orgId, metric })
      .onConflict((conflict) => conflict.doNothing())
      .executeTakeFirst();
    if (numInsertedOrUpdatedRows !== 1n) return;
    await appendEvent(tx, { type: 'usage.warned', orgId, aggregateId: orgId, payload: { metric } });
  }
}
