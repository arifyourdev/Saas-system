import { Inject, Injectable } from '@nestjs/common';
import { sql } from 'kysely';

import { CoreDb, type TenantTx } from '../../../platform/database/core-db.js';
import { appendEvent } from '../../../platform/events/event.js';
import { LOGGER, type Logger } from '../../../platform/logging/logger.js';
import { recordAudit } from '../../audit/index.js';
import { compare, newsOf, sortOut, trialEndsSoon, type Standing } from '../domain/subscription-change.js';
import {
  PaymentProvider,
  type ProviderInvoice,
  type ProviderSubscription,
} from '../infrastructure/payment-provider.js';

/** Which invoices to copy as well. */
export type InvoiceChoice = 'none' | 'recent' | { invoiceId: string | null; paymentId: string | null };

/** The provider answers, but has never heard of this customer. */
export class UnknownCustomer extends Error {}

/**
 * For everything here. Without a user, because a row that only repeats what the provider knows can be written again:
 * it must not make a retried request look as if it had already taken effect.
 */
export const bySystem = (orgId: string): { orgId: string; userId: null } => ({ orgId, userId: null });

/**
 * Copies the present state from the provider, which is the one that knows who pays. Every path leads here:
 * webhooks, the owner's own changes and the daily check. So it does not matter if a webhook comes late, twice,
 * in the wrong order or not at all.
 */
@Injectable()
export class BillingSync {
  constructor(
    private readonly db: CoreDb,
    private readonly provider: PaymentProvider,
    @Inject(LOGGER) private readonly logger: Logger,
  ) {}

  async run(orgId: string, choice: InvoiceChoice = 'none'): Promise<void> {
    const start = await this.db.tenant(bySystem(orgId), async (tx) => {
      const customer = await tx
        .selectFrom('billing_customers')
        // As text, because JavaScript would drop the microseconds.
        .select(['provider_customer_id as id', sql<string>`clock_timestamp()::text`.as('askedAt')])
        .where('org_id', '=', orgId)
        .executeTakeFirst();
      return customer && { ...customer, invoiceId: await findInvoice(tx, orgId, choice) };
    });
    if (!start) return;

    const [customer, invoices] = await Promise.all([
      this.provider.readCustomer(start.id),
      start.invoiceId === null
        ? choice === 'recent'
          ? this.provider.readRecentInvoices(start.id)
          : []
        : this.provider.readInvoice(start.invoiceId),
    ]);
    // Taking this for "no subscription" would move every customer to Free on the day someone sets a wrong key.
    if (!customer) throw new UnknownCustomer(`The provider does not know customer ${start.id}`);

    await this.db.tenant(bySystem(orgId), async (tx) => {
      const { current } = await tx
        .selectFrom('billing_customers')
        .select(sql<boolean>`coalesce(synced_at <= ${start.askedAt}::timestamptz, true)`.as('current'))
        .where('org_id', '=', orgId)
        .forUpdate()
        .executeTakeFirstOrThrow();
      // Someone who asked later was faster. Their answer is at least as new.
      if (current) {
        await tx
          .updateTable('billing_customers')
          .set({
            synced_at: start.askedAt,
            ...(customer.email !== null && { billing_email: customer.email }),
          })
          .where('org_id', '=', orgId)
          .execute();
        await this.saveSubscriptions(tx, orgId, customer.subscriptions);
      }
      for (const invoice of invoices) await saveInvoice(tx, orgId, invoice, start.askedAt);
    });
  }

  private async saveSubscriptions(
    tx: TenantTx,
    orgId: string,
    theirs: readonly ProviderSubscription[],
  ): Promise<void> {
    const plans = await tx.selectFrom('plans').select(['key', 'name', 'provider_product_id']).execute();
    const planOf = ({ productId }: ProviderSubscription) => {
      const plan = plans.find(({ provider_product_id }) => provider_product_id === productId);
      if (!plan) throw new Error(`No plan belongs to the product ${productId}`);
      return plan;
    };
    const rows = await tx.selectFrom('subscriptions').selectAll().where('org_id', '=', orgId).execute();
    const stored = rows.find(({ status }) => status !== 'cancelled') ?? null;
    const { current, ended, surplus } = sortOut(theirs, stored?.provider_subscription_id ?? null);
    if (surplus.length > 0) {
      this.logger.error(
        { orgId, kept: current?.id, surplus: surplus.map(({ id }) => id) },
        'a customer pays for more than one subscription: cancel and refund the others by hand',
      );
    }

    // First what is over, because only one may be live at a time.
    if (stored && stored.provider_subscription_id !== current?.id) {
      const last = ended.find(({ id }) => id === stored.provider_subscription_id);
      // A plan granted by hand stays until a bought one replaces it.
      if (stored.provider_subscription_id !== null || current) {
        await tx
          .updateTable('subscriptions')
          .set({ status: 'cancelled', cancelled_at: last?.cancelledAt ?? sql<Date>`now()` })
          .where('org_id', '=', orgId)
          .where('id', '=', stored.id)
          .execute();
      }
    }
    for (const subscription of ended) {
      if (rows.some(({ provider_subscription_id }) => provider_subscription_id === subscription.id)) continue;
      const row = toRow(subscription, planOf(subscription).key);
      await tx
        .insertInto('subscriptions')
        .values({ org_id: orgId, ...row })
        .execute();
    }

    const before = stored && toStanding(stored);
    if (!current) {
      if (!stored?.provider_subscription_id || !before) return;
      const { name } = plans.find(({ key }) => key === before.plan) ?? { name: before.plan };
      await this.announce(tx, orgId, stored.id, {
        before,
        after: { ...before, status: 'cancelled' },
        planName: name,
      });
      return;
    }

    const plan = planOf(current);
    const row = toRow(current, plan.key);
    const known = rows.find(({ provider_subscription_id }) => provider_subscription_id === current.id);
    if (known && !differs(known, row) && (known.trial_reminded_at || !trialEndsSoon(current, new Date())))
      return;
    const saved = known
      ? await tx
          .updateTable('subscriptions')
          .set(row)
          .where('org_id', '=', orgId)
          .where('id', '=', known.id)
          .returning(['id', 'trial_reminded_at'])
          .executeTakeFirstOrThrow()
      : await tx
          .insertInto('subscriptions')
          .values({ org_id: orgId, ...row })
          .returning(['id', 'trial_reminded_at'])
          .executeTakeFirstOrThrow();
    await this.announce(tx, orgId, saved.id, { before, after: toStanding(row), planName: plan.name });

    if (saved.trial_reminded_at === null && trialEndsSoon(current, new Date())) {
      await tx
        .updateTable('subscriptions')
        .set({ trial_reminded_at: sql<Date>`now()` })
        .where('org_id', '=', orgId)
        .where('id', '=', saved.id)
        .execute();
      const payload = { plan: plan.name, endsAt: current.trialEndsAt?.toISOString() };
      await appendEvent(tx, { type: 'billing.trial_ending', orgId, aggregateId: saved.id, payload });
    }
  }

  /** In the transaction of the change, so each is announced exactly once, whatever brought us here. */
  private async announce(
    tx: TenantTx,
    orgId: string,
    id: string,
    { before, after, planName }: { before: Standing | null; after: Standing; planName: string },
  ): Promise<void> {
    await appendEvent(tx, { type: 'subscription.changed', orgId, aggregateId: id, payload: {} });
    const changes = compare(before, after);
    if (Object.keys(changes).length === 0) return;
    await recordAudit(tx, {
      orgId,
      actorUserId: null,
      action: 'subscription.changed',
      targetType: 'subscription',
      targetId: id,
      metadata: changes,
    });
    const news = newsOf(before, after);
    if (news) await appendEvent(tx, { type: news, orgId, aggregateId: id, payload: { plan: planName } });
  }
}

/** The invoice that a webhook is about. A refund only names the payment. */
async function findInvoice(tx: TenantTx, orgId: string, choice: InvoiceChoice): Promise<string | null> {
  if (typeof choice === 'string') return null;
  if (choice.invoiceId !== null || choice.paymentId === null) return choice.invoiceId;
  const found = await tx
    .selectFrom('payments as p')
    .innerJoin('invoices as i', (join) =>
      join.onRef('i.org_id', '=', 'p.org_id').onRef('i.id', '=', 'p.invoice_id'),
    )
    .select('i.provider_invoice_id')
    .where('p.org_id', '=', orgId)
    .where('p.provider_payment_id', '=', choice.paymentId)
    .executeTakeFirst();
  // Not copied yet: the webhook about its invoice will bring it, with the refund.
  return found?.provider_invoice_id ?? null;
}

const toRow = (subscription: ProviderSubscription, planKey: string) => ({
  provider_subscription_id: subscription.id,
  plan_key: planKey,
  status: subscription.status,
  self_service: subscription.selfService,
  billing_interval: subscription.price?.interval ?? null,
  currency: subscription.price?.currency ?? null,
  unit_amount_minor: subscription.price?.amountMinor ?? null,
  seats: subscription.seats,
  current_period_start: subscription.periodStart,
  current_period_end: subscription.periodEnd,
  trial_ends_at: subscription.trialEndsAt,
  cancel_at_period_end: subscription.endsAtPeriodEnd,
  cancelled_at: subscription.cancelledAt,
});
type Row = ReturnType<typeof toRow>;

const toStanding = (
  row: Pick<Row, 'plan_key' | 'cancel_at_period_end'> & { status: string; billing_interval: string | null },
): Standing => ({
  plan: row.plan_key,
  status: row.status as Standing['status'],
  interval: row.billing_interval,
  endsAtPeriodEnd: row.cancel_at_period_end,
});

const asText = (value: unknown): string => (value instanceof Date ? value.toISOString() : String(value));
/** Saves writing when nothing changed, as in most daily checks. */
const differs = (known: Record<string, unknown>, row: Row): boolean =>
  Object.entries(row).some(([column, value]) => asText(known[column]) !== asText(value));

async function saveInvoice(
  tx: TenantTx,
  orgId: string,
  invoice: ProviderInvoice,
  askedAt: string,
): Promise<void> {
  const subscription = invoice.subscriptionId
    ? await tx
        .selectFrom('subscriptions')
        .select('id')
        .where('org_id', '=', orgId)
        .where('provider_subscription_id', '=', invoice.subscriptionId)
        .executeTakeFirst()
    : undefined;
  const row = {
    subscription_id: subscription?.id ?? null,
    number: invoice.number,
    status: invoice.status,
    currency: invoice.currency,
    subtotal_minor: invoice.subtotalMinor,
    tax_minor: invoice.taxMinor,
    total_minor: invoice.totalMinor,
    amount_paid_minor: invoice.amountPaidMinor,
    issued_at: invoice.issuedAt,
    due_at: invoice.dueAt,
    paid_at: invoice.paidAt,
    synced_at: askedAt,
  };
  await tx
    .insertInto('invoices')
    .values({ org_id: orgId, provider_invoice_id: invoice.id, ...row })
    .onConflict((conflict) =>
      conflict
        .column('provider_invoice_id')
        .doUpdateSet(row)
        .whereRef('invoices.synced_at', '<=', 'excluded.synced_at'),
    )
    .execute();
  const { id } = await tx
    .selectFrom('invoices')
    .select('id')
    .where('org_id', '=', orgId)
    .where('provider_invoice_id', '=', invoice.id)
    .executeTakeFirstOrThrow();
  for (const payment of invoice.payments) {
    const paid = {
      invoice_id: id,
      status: payment.status,
      currency: payment.currency,
      amount_minor: payment.amountMinor,
      refunded_minor: payment.refundedMinor,
      failure_code: payment.failureCode,
      card_brand: payment.card?.brand ?? null,
      card_last4: payment.card?.last4 ?? null,
      created_at: payment.createdAt,
      synced_at: askedAt,
    };
    await tx
      .insertInto('payments')
      .values({ org_id: orgId, provider_payment_id: payment.id, ...paid })
      .onConflict((conflict) =>
        conflict
          .column('provider_payment_id')
          .doUpdateSet(paid)
          .whereRef('payments.synced_at', '<=', 'excluded.synced_at'),
      )
      .execute();
  }
}
