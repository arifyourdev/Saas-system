import type { BillingInterval } from '@saas/contracts';
import Stripe from 'stripe';

import { connectStripe, lookupKey, ours, productOf, type PaymentConfig } from './payment-provider.js';

export interface Offer {
  plan: string;
  name: string;
  currency: string;
  /** For one member, in the smallest unit such as cents. Left out for plans that are arranged with each customer. */
  amounts: Partial<Record<BillingInterval, number>>;
}

/**
 * Creates at Stripe what the application expects there: a product for each plan, its prices, and settings for the
 * customer portal. Leaves alone what exists, so it is safe to run again and never changes a price.
 */
export async function setUpPayments(
  config: PaymentConfig,
  offers: readonly Offer[],
  log: (line: string) => void,
): Promise<void> {
  const stripe = connectStripe(config);
  if (!stripe) throw new Error('Set STRIPE_SECRET_KEY first');

  for (const { plan, name, currency, amounts } of offers) {
    const id = productOf(plan);
    const exists = await stripe.products.retrieve(id).catch((error: unknown) => {
      if (error instanceof Stripe.errors.StripeError && error.code === 'resource_missing') return null;
      throw error;
    });
    if (!exists) await stripe.products.create({ id, name, metadata: ours });
    log(`${exists ? 'exists ' : 'created'}  product ${id}`);

    for (const [interval, amount] of Object.entries(amounts) as [BillingInterval, number][]) {
      const lookup_key = lookupKey(plan, interval);
      const { data } = await stripe.prices.list({ lookup_keys: [lookup_key], active: true });
      const [present] = data;
      if (!present) {
        await stripe.prices.create({
          ...{ product: id, currency, unit_amount: amount, lookup_key, metadata: ours },
          recurring: { interval },
        });
      }
      const costs = present ? `${present.unit_amount} ${present.currency}` : `${amount} ${currency}`;
      log(`${present ? 'exists ' : 'created'}  price ${lookup_key}: ${costs}`);
    }
  }

  const { data } = await stripe.billingPortal.configurations.list({ active: true, limit: 100 });
  const portal = data.find(({ metadata }) => metadata?.['app'] === ours.app);
  if (!portal) {
    await stripe.billingPortal.configurations.create({
      name: 'SaaS',
      metadata: ours,
      features: {
        payment_method_update: { enabled: true },
        invoice_history: { enabled: true },
        customer_update: { enabled: true, allowed_updates: ['name', 'email', 'address', 'tax_id'] },
        // Plans are changed and cancelled in our product only, where the audit log records who did it.
        subscription_cancel: { enabled: false },
        subscription_update: { enabled: false },
      },
    });
  }
  log(`${portal ? 'exists ' : 'created'}  settings of the customer portal`);
}
