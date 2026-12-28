import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';

import { CoreDb } from '../../../platform/database/core-db.js';
import { appendEvent } from '../../../platform/events/event.js';
import { LOGGER, type Logger } from '../../../platform/logging/logger.js';
import { PaymentProvider } from '../infrastructure/payment-provider.js';
import { bySystem } from './billing-sync.js';

/** Choose exactly these when you create the webhook at Stripe. Any other is accepted and ignored. */
export const webhookTypes: readonly string[] = [
  ...['customer.updated', 'customer.deleted'],
  ...['customer.subscription.created', 'customer.subscription.updated', 'customer.subscription.deleted'],
  ...['customer.subscription.trial_will_end'],
  ...['invoice.finalized', 'invoice.paid', 'invoice.payment_failed', 'invoice.voided'],
  ...['invoice.marked_uncollectible', 'charge.refunded'],
];
export const providerChanged = 'billing.provider_changed';

/**
 * Receives "something changed" from the provider and answers at once. The worker then reads what is true now, so
 * nothing in the message is believed beyond whom it is about.
 */
@Injectable()
export class Webhooks {
  constructor(
    private readonly db: CoreDb,
    private readonly provider: PaymentProvider,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  async receive(body: Buffer, signature: string): Promise<void> {
    const { id, type, customerId, invoiceId, paymentId } = this.provider.readWebhook(body, signature);
    if (!customerId || !webhookTypes.includes(type)) return;
    const orgId = await this.db.anonymous(async (tx) => {
      const { rows } = await sql<{ id: string | null }>`
        select app.find_org_by_billing_customer('stripe', ${customerId}) as id`.execute(tx);
      return rows[0]?.id ?? null;
    });
    if (!orgId) {
      // The account may have customers of another product, and organizations are erased some day.
      this.logger.info({ eventId: id, type }, 'webhook about a customer that is not ours');
      return;
    }
    await this.db.tenant(bySystem(orgId), async (tx) => {
      const { numInsertedOrUpdatedRows } = await tx
        .insertInto('webhook_events')
        .values({ provider: 'stripe', provider_event_id: id, type })
        .onConflict((conflict) => conflict.doNothing())
        .executeTakeFirst();
      if (numInsertedOrUpdatedRows !== 1n) return; // delivered before
      const payload = { invoiceId, paymentId };
      await appendEvent(tx, { type: providerChanged, orgId, aggregateId: orgId, payload });
    });
  }
}
