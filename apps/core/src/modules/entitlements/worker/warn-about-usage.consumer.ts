import { Injectable } from '@nestjs/common';

import type { TenantTx, Tx } from '../../../platform/database/core-db.js';
import { appendEvent, type DomainEvent, type EventConsumer } from '../../../platform/events/event.js';
import { readRoom, readRoomForCredits } from '../application/entitlements.js';

const warnFrom = 0.8;

/** Says in time that the storage or the AI credits are running out, at most once a month for each. */
@Injectable()
export class WarnAboutUsage implements EventConsumer {
  readonly name = 'usage-warning';
  /** A smaller plan can also be the reason. */
  readonly eventTypes = ['file.ready', 'ai.run_changed', 'subscription.changed'];

  async handle(anyTx: Tx, { orgId, type }: DomainEvent): Promise<void> {
    if (!orgId) return;
    const tx = anyTx as TenantTx; // the event names an organization, so the transaction belongs to it
    if (type !== 'ai.run_changed') {
      await this.warn(tx, orgId, 'storage_bytes', await readRoom(tx, orgId, 'storage_bytes'));
    }
    if (type !== 'file.ready') {
      await this.warn(tx, orgId, 'ai_credits_per_month', await readRoomForCredits(tx, orgId));
    }
  }

  private async warn(
    tx: TenantTx,
    orgId: string,
    metric: 'storage_bytes' | 'ai_credits_per_month',
    { used, max }: { used: number; max: number | null },
  ): Promise<void> {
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
