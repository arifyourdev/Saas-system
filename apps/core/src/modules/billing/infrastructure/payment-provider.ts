import { createHash } from 'node:crypto';

import type { BillingInterval, PlanPreview, Price } from '@saas/contracts';
import Stripe from 'stripe';
import { z } from 'zod';

import { AppError } from '../../../platform/errors/app-error.js';

export interface PaymentConfig {
  STRIPE_SECRET_KEY?: string | undefined;
  STRIPE_WEBHOOK_SECRETS?: string[] | undefined;
  STRIPE_API_URL?: string | undefined;
  STRIPE_AUTOMATIC_TAX?: boolean | undefined;
  WEB_URL: string;
}

/** A price as the provider knows it. */
export interface ProviderPrice extends Price {
  id: string;
  plan: string;
}

export interface ProviderSubscription {
  id: string;
  /** One of the products in `core.plans.provider_product_id`. */
  productId: string;
  status: 'trialing' | 'active' | 'past_due' | 'unpaid' | 'cancelled';
  selfService: boolean;
  /** null for prices that are not a fixed amount for each seat and month or year. */
  price: Price | null;
  seats: number;
  periodStart: Date | null;
  periodEnd: Date | null;
  trialEndsAt: Date | null;
  endsAtPeriodEnd: boolean;
  cancelledAt: Date | null;
  createdAt: Date;
}

export interface ProviderPayment {
  id: string;
  status: 'pending' | 'succeeded' | 'failed' | 'refunded' | 'partially_refunded' | 'disputed';
  currency: string;
  amountMinor: number;
  refundedMinor: number;
  failureCode: string | null;
  card: { brand: string; last4: string } | null;
  createdAt: Date;
}

export interface ProviderInvoice {
  id: string;
  subscriptionId: string | null;
  number: string | null;
  status: 'open' | 'paid' | 'void' | 'uncollectible';
  currency: string;
  subtotalMinor: number;
  taxMinor: number;
  totalMinor: number;
  amountPaidMinor: number;
  issuedAt: Date;
  dueAt: Date | null;
  paidAt: Date | null;
  payments: ProviderPayment[];
}

export interface ProviderEvent {
  id: string;
  type: string;
  customerId: string | null;
  invoiceId: string | null;
  paymentId: string | null;
}

/** Marks what this application made, in an account that may also be used for other things. */
export const ours = { app: 'saas' };
export const productOf = (plan: string): string => `plan_${plan}`;
/** Points at the present price. Moving it to a new price changes what new customers pay. */
export const lookupKey = (plan: string, interval: BillingInterval): string => `${plan}_${interval}`;
const intervals: BillingInterval[] = ['month', 'year'];

/** Of a webhook we use only the IDs. The rest is read from the provider, which knows the present state. */
const eventSchema = z.object({
  id: z.string(),
  type: z.string(),
  data: z.object({
    object: z.object({
      id: z.string().optional(),
      object: z.string(),
      customer: z.string().nullish(),
      payment_intent: z.string().nullish(),
    }),
  }),
});

/**
 * Everything we say to the payment provider, in our own words. The only file that knows Stripe, so another
 * provider would replace this one. Without a key every call answers that payments are not available.
 */
export class PaymentProvider {
  readonly #stripe: Stripe | null;
  #portalConfiguration: string | null = null;

  constructor(private readonly config: PaymentConfig) {
    this.#stripe = connectStripe(config);
  }

  get available(): boolean {
    return this.#stripe !== null;
  }

  /** What can be bought online now. */
  async listPrices(plans: readonly string[]): Promise<ProviderPrice[]> {
    const keys = plans.flatMap((plan) => intervals.map((interval) => ({ plan, interval })));
    const { data } = await this.ask((stripe) =>
      stripe.prices.list({
        active: true,
        lookup_keys: keys.map(({ plan, interval }) => lookupKey(plan, interval)),
        limit: 100,
      }),
    );
    return keys.flatMap(({ plan, interval }) => {
      const found = data.find((price) => price.lookup_key === lookupKey(plan, interval));
      if (!found) return [];
      const price = toPrice(found);
      // A key moved to a price of another product or interval would sell something other than it says.
      if (price?.interval !== interval || idOf(found.product) !== productOf(plan)) {
        throw new Error(`The price with lookup key ${lookupKey(plan, interval)} does not fit its name`);
      }
      return [{ ...price, id: found.id, plan }];
    });
  }

  async createCustomer(customer: {
    orgId: string;
    name: string;
    email: string;
    /** The customer that the provider has lost. */
    insteadOf: string | null;
  }): Promise<string> {
    const { orgId, name, email } = customer;
    // Two attempts within a day give one customer. Repeating the exact request would even bring back a lost one.
    const idempotencyKey = `customer-${createHash('sha256').update(JSON.stringify(customer)).digest('hex')}`;
    const created = await this.ask((stripe) =>
      stripe.customers.create({ name, email, metadata: { ...ours, orgId } }, { idempotencyKey }),
    );
    return created.id;
  }

  /**
   * The present state. A customer that was deleted has no subscriptions left. null means that the provider never
   * heard of them, which points at a wrong key and must not be taken for a cancellation.
   */
  async readCustomer(
    customerId: string,
  ): Promise<{ email: string | null; subscriptions: ProviderSubscription[] } | null> {
    return await this.ask(async (stripe) => {
      const customer = await stripe.customers.retrieve(customerId).catch((error: unknown) => {
        if (error instanceof Stripe.errors.StripeError && error.code === 'resource_missing') return null;
        throw error;
      });
      if (!customer) return null;
      if (customer.deleted) return { email: null, subscriptions: [] };
      const { data } = await stripe.subscriptions.list({ customer: customerId, status: 'all', limit: 100 });
      return { email: customer.email, subscriptions: data.flatMap(toSubscription) };
    });
  }

  /** A page to pay on. Card details go there and never to us. */
  async createCheckout(order: {
    customerId: string;
    orgId: string;
    price: ProviderPrice;
    seats: number;
    trialDays: number;
  }): Promise<{ url: string; expiresAt: Date }> {
    const { customerId, orgId, price, seats, trialDays } = order;
    const back = this.billingPage(orgId);
    return await this.ask(async (stripe) => {
      const session = await stripe.checkout.sessions.create({
        mode: 'subscription',
        customer: customerId,
        client_reference_id: orgId,
        line_items: [{ price: price.id, quantity: seats }],
        success_url: `${back}?checkout=done`,
        cancel_url: `${back}?checkout=cancelled`,
        // For the invoice: companies need their address and tax number on it.
        customer_update: { address: 'auto', name: 'auto' },
        tax_id_collection: { enabled: true },
        automatic_tax: { enabled: this.config.STRIPE_AUTOMATIC_TAX ?? false },
        // Everyone pays in the currency of the price.
        adaptive_pricing: { enabled: false },
        subscription_data: {
          metadata: { ...ours, orgId, selfService: 'true' },
          ...(trialDays > 0 && { trial_period_days: trialDays }),
          ...(price.interval === 'year' && { pending_invoice_item_interval: monthly }),
        },
      });
      // A second open page could buy a second subscription. Whoever opens one closes all but the newest, and two
      // people who do so together agree on which one that is.
      const open = await stripe.checkout.sessions.list({ customer: customerId, status: 'open', limit: 100 });
      const [newest = session, ...older] = open.data.toSorted(
        (a, b) => b.created - a.created || (a.id < b.id ? 1 : -1),
      );
      await Promise.all(
        older.map(({ id }) =>
          stripe.checkout.sessions.expire(id).catch((error: unknown) => {
            // Finished or closed meanwhile. If someone paid there, the webhook brings the subscription.
            if (!(error instanceof Stripe.errors.StripeInvalidRequestError)) throw error;
          }),
        ),
      );
      if (!newest.url) throw new Error('The provider gave no address for the payment page');
      return { url: newest.url, expiresAt: toDate(newest.expires_at) };
    });
  }

  /** Where the customer changes card, billing address and tax number, and finds receipts. */
  async createPortal(customerId: string, orgId: string): Promise<string> {
    return await this.ask(async (stripe) => {
      this.#portalConfiguration ??=
        (await stripe.billingPortal.configurations.list({ active: true, limit: 100 })).data.find(
          ({ metadata }) => metadata?.['app'] === ours.app,
        )?.id ?? null;
      if (!this.#portalConfiguration) throw new Error('Run setup:payments first: it creates the settings');
      const session = await stripe.billingPortal.sessions.create({
        customer: customerId,
        configuration: this.#portalConfiguration,
        return_url: this.billingPage(orgId),
      });
      return session.url;
    });
  }

  /** Added or removed days appear on the next invoice. */
  async setSeats(subscriptionId: string, seats: number): Promise<void> {
    await this.ask(async (stripe) => {
      const { id } = await planItem(stripe, subscriptionId);
      await stripe.subscriptions.update(subscriptionId, { items: [{ id, quantity: seats }] });
    });
  }

  /** Charges the difference now. If that fails, nothing changes. */
  async changePrice(subscriptionId: string, price: ProviderPrice, seats: number): Promise<void> {
    await this.ask(async (stripe) => {
      const { id } = await planItem(stripe, subscriptionId);
      await stripe.subscriptions.update(subscriptionId, {
        items: [{ id, price: price.id, quantity: seats }],
        proration_behavior: 'always_invoice',
        payment_behavior: 'error_if_incomplete',
        // Someone who joins in January would otherwise be billed in December.
        pending_invoice_item_interval: price.interval === 'year' ? monthly : '',
      });
    });
  }

  async previewPrice(subscriptionId: string, price: ProviderPrice, seats: number): Promise<PlanPreview> {
    return await this.ask(async (stripe) => {
      const { id } = await planItem(stripe, subscriptionId);
      const invoice = await stripe.invoices.createPreview({
        subscription: subscriptionId,
        subscription_details: {
          items: [{ id, price: price.id, quantity: seats }],
          proration_behavior: 'always_invoice',
        },
      });
      return {
        currency: invoice.currency,
        dueNowMinor: Math.max(invoice.amount_due, 0),
        creditMinor: Math.max(-invoice.total, 0),
      };
    });
  }

  async cancelAtPeriodEnd(subscriptionId: string): Promise<void> {
    await this.ask((stripe) => stripe.subscriptions.update(subscriptionId, { cancel_at_period_end: true }));
  }

  /** Takes back a cancellation, however it was planned. */
  async keep(subscriptionId: string): Promise<void> {
    await this.ask(async (stripe) => {
      const { cancel_at_period_end } = await stripe.subscriptions.retrieve(subscriptionId);
      await stripe.subscriptions.update(
        subscriptionId,
        cancel_at_period_end ? { cancel_at_period_end: false } : { cancel_at: '' },
      );
    });
  }

  /** At once and without a refund. */
  async cancelNow(subscriptionId: string): Promise<void> {
    await this.ask((stripe) => stripe.subscriptions.cancel(subscriptionId));
  }

  async readInvoice(invoiceId: string): Promise<ProviderInvoice[]> {
    return await this.ask(async (stripe) =>
      toInvoice(stripe, await stripe.invoices.retrieve(invoiceId)).then((found) => (found ? [found] : [])),
    );
  }

  async readRecentInvoices(customerId: string): Promise<ProviderInvoice[]> {
    return await this.ask(async (stripe) => {
      const { data } = await stripe.invoices.list({ customer: customerId, limit: 10 });
      const found = await Promise.all(data.map((invoice) => toInvoice(stripe, invoice)));
      return found.filter((invoice) => invoice !== null);
    });
  }

  async readInvoiceLinks(invoiceId: string): Promise<{ pdfUrl: string | null; pageUrl: string | null }> {
    const invoice = await this.ask((stripe) => stripe.invoices.retrieve(invoiceId));
    return { pdfUrl: invoice.invoice_pdf ?? null, pageUrl: invoice.hosted_invoice_url ?? null };
  }

  /** Checks that the provider sent this, within the last five minutes. */
  readWebhook(body: Buffer, signature: string): ProviderEvent {
    const secrets = this.config.STRIPE_WEBHOOK_SECRETS ?? [];
    // Anyone can call this address. Being unavailable would be logged as an error each time.
    if (secrets.length === 0) throw new AppError('not_found');
    // While a secret is being replaced, both are valid.
    for (const secret of secrets) {
      let verified: unknown;
      try {
        verified = Stripe.webhooks.constructEvent(body, signature, secret);
      } catch {
        continue;
      }
      const event = eventSchema.parse(verified);
      const { id = null, object, customer = null, payment_intent = null } = event.data.object;
      return {
        id: event.id,
        type: event.type,
        customerId: object === 'customer' ? id : customer,
        invoiceId: object === 'invoice' ? id : null,
        paymentId: object === 'charge' ? payment_intent : null,
      };
    }
    throw new AppError('malformed_request', 'The signature is missing, wrong or too old');
  }

  private billingPage(orgId: string): string {
    return `${this.config.WEB_URL}/orgs/${orgId}/settings/billing`;
  }

  private async ask<T>(work: (stripe: Stripe) => Promise<T>): Promise<T> {
    if (!this.#stripe) throw new AppError('unavailable', 'Payments are not set up');
    try {
      return await work(this.#stripe);
    } catch (error) {
      throw explain(error);
    }
  }
}

export function connectStripe({ STRIPE_SECRET_KEY, STRIPE_API_URL }: PaymentConfig): Stripe | null {
  if (!STRIPE_SECRET_KEY) return null;
  const at = STRIPE_API_URL ? new URL(STRIPE_API_URL) : null;
  return new Stripe(STRIPE_SECRET_KEY, {
    // Two attempts must fit into the 30 seconds that a request may take.
    timeout: 10_000,
    maxNetworkRetries: 1,
    telemetry: false,
    ...(at && {
      host: at.hostname,
      port: at.port || (at.protocol === 'https:' ? 443 : 80),
      protocol: at.protocol === 'https:' ? ('https' as const) : ('http' as const),
    }),
  });
}

/** For yearly plans: bills added seats every month instead of once at the end of the year. */
const monthly = { interval: 'month', interval_count: 1 } as const;

/** Stripe's own error objects hold whole customers and payments. Only what is safe to log goes on. */
function explain(error: unknown): unknown {
  if (!(error instanceof Stripe.errors.StripeError)) return error;
  const { type, code, statusCode, requestId } = error;
  if (statusCode === 402) {
    return new AppError(
      'payment_failed',
      'The payment was refused, or the bank wants a confirmation. Check the payment method and try again',
    );
  }
  const reason = `${type} ${code ?? ''} (status ${statusCode ?? 'none'}, request ${requestId ?? 'none'})`;
  // We asked for something impossible: a mistake in our code or data that waiting does not cure.
  if (error instanceof Stripe.errors.StripeInvalidRequestError) return new Error(`Stripe refused: ${reason}`);
  const unavailable = new AppError(
    'unavailable',
    'The payment provider does not answer. Your plan keeps working; please try again later',
    undefined,
    // Too many requests from all of us together. The worker then puts the event off.
    error instanceof Stripe.errors.StripeRateLimitError ? 1 : undefined,
  );
  unavailable.cause = new Error(`Stripe failed: ${reason}`);
  return unavailable;
}

const idOf = (reference: string | { id: string }): string =>
  typeof reference === 'string' ? reference : reference.id;
const toDate = (seconds: number): Date => new Date(seconds * 1000);
const toDateOrNull = (seconds: number | null | undefined): Date | null => (seconds ? toDate(seconds) : null);

async function planItem(stripe: Stripe, subscriptionId: string): Promise<Stripe.SubscriptionItem> {
  const item = findPlanItem(await stripe.subscriptions.retrieve(subscriptionId));
  if (!item) throw new Error('The subscription has no plan in it');
  return item;
}

/** An arranged plan can have other things on the same subscription, such as a fee for setting it up. */
const findPlanItem = ({ items }: Stripe.Subscription): Stripe.SubscriptionItem | undefined =>
  items.data.find(({ price }) => idOf(price.product).startsWith(productOf('')));

function toPrice({ recurring, currency, unit_amount }: Stripe.Price): Price | null {
  const interval = intervals.find((one) => one === recurring?.interval);
  if (!interval || recurring?.interval_count !== 1 || unit_amount === null) return null;
  return { interval, currency, amountMinor: unit_amount };
}

const statuses: Partial<Record<string, ProviderSubscription['status']>> = {
  trialing: 'trialing',
  active: 'active',
  past_due: 'past_due',
  unpaid: 'unpaid',
  paused: 'unpaid',
  canceled: 'cancelled',
  // `incomplete` and `incomplete_expired` are left out: without a first payment nothing has begun.
};

function toSubscription(subscription: Stripe.Subscription): ProviderSubscription[] {
  const status = statuses[subscription.status];
  const item = findPlanItem(subscription);
  if (!status || !item) return [];
  const [start, end] = [item.current_period_start, item.current_period_end];
  return [
    {
      id: subscription.id,
      productId: idOf(item.price.product),
      status,
      selfService: subscription.metadata['selfService'] === 'true',
      price: toPrice(item.price),
      seats: Math.max(item.quantity ?? 1, 1),
      periodStart: end > start ? toDate(start) : null,
      periodEnd: end > start ? toDate(end) : null,
      trialEndsAt: toDateOrNull(subscription.trial_end),
      endsAtPeriodEnd: subscription.cancel_at_period_end || subscription.cancel_at !== null,
      // canceled_at would be when someone asked for it.
      cancelledAt: status === 'cancelled' ? (toDateOrNull(subscription.ended_at) ?? new Date()) : null,
      createdAt: toDate(subscription.created),
    },
  ];
}

const invoiceStatuses = ['open', 'paid', 'void', 'uncollectible'] as const;

/** null for a draft, which can still change and has no number yet. */
async function toInvoice(stripe: Stripe, invoice: Stripe.Invoice): Promise<ProviderInvoice | null> {
  const status = invoiceStatuses.find((one) => one === invoice.status);
  if (!status) return null;
  const { finalized_at, paid_at } = invoice.status_transitions;
  const subscription = invoice.parent?.subscription_details?.subscription;
  return {
    id: invoice.id,
    subscriptionId: subscription ? idOf(subscription) : null,
    number: invoice.number,
    status,
    currency: invoice.currency,
    subtotalMinor: invoice.subtotal,
    taxMinor: (invoice.total_taxes ?? []).reduce((sum, tax) => sum + tax.amount, 0),
    totalMinor: invoice.total,
    amountPaidMinor: invoice.amount_paid,
    issuedAt: toDate(finalized_at ?? invoice.created),
    dueAt: toDateOrNull(invoice.due_date),
    paidAt: toDateOrNull(paid_at),
    payments: await readPayments(stripe, invoice.id),
  };
}

async function readPayments(stripe: Stripe, invoiceId: string): Promise<ProviderPayment[]> {
  const { data } = await stripe.invoicePayments.list({
    invoice: invoiceId,
    limit: 100,
    expand: ['data.payment.payment_intent.latest_charge'],
  });
  return data.flatMap(({ payment }) =>
    typeof payment.payment_intent === 'object' ? toPayment(payment.payment_intent) : [],
  );
}

function toPayment(intent: Stripe.PaymentIntent): ProviderPayment[] {
  const charge = typeof intent.latest_charge === 'object' ? intent.latest_charge : null;
  // Prepared with the invoice, but nobody has tried to pay yet.
  if (!charge && !intent.last_payment_error && intent.status === 'requires_payment_method') return [];
  const card = charge?.payment_method_details?.card;
  return [
    {
      id: intent.id,
      status: paymentStatus(intent, charge),
      currency: intent.currency,
      amountMinor: intent.amount,
      refundedMinor: charge?.amount_refunded ?? 0,
      // The bank's own reason, such as a stolen card, is only for us and stays with the provider.
      failureCode:
        intent.status === 'succeeded'
          ? null
          : (intent.last_payment_error?.code ?? charge?.failure_code ?? null),
      card: card?.brand && card.last4 ? { brand: card.brand, last4: card.last4 } : null,
      createdAt: toDate(intent.created),
    },
  ];
}

function paymentStatus(
  intent: Stripe.PaymentIntent,
  charge: Stripe.Charge | null,
): ProviderPayment['status'] {
  if (charge?.disputed) return 'disputed';
  if (charge?.refunded) return 'refunded';
  if (charge && charge.amount_refunded > 0) return 'partially_refunded';
  if (intent.status === 'succeeded') return 'succeeded';
  return intent.status === 'canceled' || intent.status === 'requires_payment_method' ? 'failed' : 'pending';
}
