import { Injectable } from '@nestjs/common';
import { z } from 'zod';

import { CoreDb } from '../../../platform/database/core-db.js';
import type { DomainEvent, ExternalConsumer } from '../../../platform/events/event.js';
import { BillingSync, bySystem, type InvoiceChoice } from '../application/billing-sync.js';
import { countSeats, readLive } from '../application/subscriptions.js';
import { providerChanged } from '../application/webhooks.js';
import { PaymentProvider } from '../infrastructure/payment-provider.js';

const checkDue = 'billing.check_due';
const changeSchema = z.object({
  invoiceId: z.string().nullable().default(null),
  paymentId: z.string().nullable().default(null),
});

/**
 * Keeps us and the payment provider in step, in both directions: copies what happened there, then tells it about
 * members who joined or left and about closed organizations.
 */
@Injectable()
export class KeepBillingInStep implements ExternalConsumer {
  readonly name = 'billing';
  readonly eventTypes = [providerChanged, checkDue, 'access.changed', 'organization.closed'];

  constructor(
    private readonly db: CoreDb,
    private readonly provider: PaymentProvider,
    private readonly sync: BillingSync,
  ) {}

  async deliver({ orgId, type, payload }: DomainEvent): Promise<void> {
    if (!orgId || !this.provider.available) return;
    if (type === providerChanged || type === checkDue) {
      const choice: InvoiceChoice = type === checkDue ? 'recent' : changeSchema.parse(payload);
      await this.sync.run(orgId, choice);
    }
    await this.tellProvider(orgId);
  }

  /**
   * Sends the present number, never "one more", so repeating it does no harm. Then looks again: whoever writes last
   * also notices if the number changed meanwhile.
   */
  private async tellProvider(orgId: string): Promise<void> {
    for (let turn = 0; turn < 5; turn++) {
      const found = await this.db.tenant(bySystem(orgId), async (tx) => {
        const live = await readLive(tx, orgId);
        const id = live?.provider_subscription_id;
        if (!live || !id) return null;
        const { deleted_at } = await tx
          .selectFrom('organizations')
          .select('deleted_at')
          .where('id', '=', orgId)
          .executeTakeFirstOrThrow();
        return { id, live, closed: deleted_at !== null, members: await countSeats(tx, orgId) };
      });
      if (!found) return;
      const { id, live, closed, members } = found;
      if (closed) await this.provider.cancelNow(id);
      else if (live.self_service && live.status !== 'unpaid' && live.seats !== members) {
        await this.provider.setSeats(id, members);
      } else return;
      await this.sync.run(orgId);
    }
    throw new Error('The number of members keeps changing');
  }
}
