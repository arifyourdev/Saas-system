import { Injectable } from '@nestjs/common';
import type { Billing, Checkout, ChoosePlan, PlanPreview, Subscription } from '@saas/contracts';
import { sql } from 'kysely';

import { CoreDb, type TenantTx } from '../../../platform/database/core-db.js';
import { AppError } from '../../../platform/errors/app-error.js';
import type { OrgAccess } from '../../../platform/http/access.js';
import { recordAudit } from '../../audit/index.js';
import { PaymentProvider, type ProviderPrice } from '../infrastructure/payment-provider.js';
import { BillingSync, bySystem, UnknownCustomer } from './billing-sync.js';

/** Once for each organization. The card is asked for first, which keeps people from starting trials by the dozen. */
const trialDays = 14;

/** What the owner sees and does. Every change is made at the provider first and then copied from there. */
@Injectable()
export class Subscriptions {
  constructor(
    private readonly db: CoreDb,
    private readonly provider: PaymentProvider,
    private readonly sync: BillingSync,
  ) {}

  async read({ orgId }: OrgAccess): Promise<Billing> {
    return await this.db.tenant(bySystem(orgId), async (tx) => {
      const { rows } = await sql<{ key: string; name: string }>`
        select p.key, p.name from core.plans p
        where p.key = (select l.plan_key from app.effective_limits(${orgId}) l limit 1)`.execute(tx);
      const [plan] = rows;
      if (!plan) throw new Error('An organization always has a plan');
      const customer = await tx
        .selectFrom('billing_customers')
        .select('billing_email')
        .where('org_id', '=', orgId)
        .executeTakeFirst();
      const live = await readLive(tx, orgId);
      return {
        plan,
        subscription: live && toSubscription(live),
        trialDays: await readTrialDays(tx, orgId),
        billingEmail: customer?.billing_email ?? null,
        paymentsAvailable: this.provider.available,
      };
    });
  }

  /** Opens a page to buy a plan. Nothing changes until someone pays there. */
  async checkout(access: OrgAccess, choice: ChoosePlan): Promise<Checkout> {
    const { orgId } = access;
    const price = await this.findPrice(choice);
    const customerId = await this.readyCustomer(access);
    const order = await this.db.tenant(bySystem(orgId), async (tx) => {
      const live = await readLive(tx, orgId);
      if (live?.provider_subscription_id) {
        throw new AppError('rule_violated', 'There already is a paid plan. Change that one instead');
      }
      await tx
        .updateTable('billing_customers')
        .set({ checkout_started_at: sql<Date>`now()` })
        .where('org_id', '=', orgId)
        .execute();
      return { seats: await countSeats(tx, orgId), trialDays: await readTrialDays(tx, orgId) };
    });
    const { url, expiresAt } = await this.provider.createCheckout({ customerId, orgId, price, ...order });
    await this.note(access, 'subscription.checkout_started', null, { ...choice });
    return { url, expiresAt: expiresAt.toISOString() };
  }

  /** Opens the page for the card, the billing address and receipts. */
  async portal({ orgId }: OrgAccess): Promise<{ url: string }> {
    const customer = await this.readCustomer(orgId);
    if (!customer) throw new AppError('not_found', 'Buy a plan first');
    return { url: await this.provider.createPortal(customer.id, orgId) };
  }

  async preview(access: OrgAccess, choice: ChoosePlan): Promise<PlanPreview> {
    const { live, price, seats } = await this.prepareChange(access.orgId, choice);
    return await this.provider.previewPrice(live.provider_subscription_id, price, seats);
  }

  /** Applies at once. The difference is charged now, or kept for the next invoices. */
  async changePlan(access: OrgAccess, choice: ChoosePlan): Promise<Billing> {
    const { live, price, seats } = await this.prepareChange(access.orgId, choice);
    if (live.plan_key !== choice.plan || live.billing_interval !== choice.interval) {
      await this.provider.changePrice(live.provider_subscription_id, price, seats);
      await this.note(access, 'subscription.plan_chosen', live.id, {
        plan: [live.plan_key, choice.plan],
        interval: [live.billing_interval, choice.interval],
      });
      await this.sync.run(access.orgId);
    }
    return await this.read(access);
  }

  /** The plan runs until the end of what is paid for. If that payment is late, it ends now. */
  async cancel(access: OrgAccess): Promise<Billing> {
    const live = await this.requireOwn(access.orgId);
    if (!live.cancel_at_period_end) {
      const { provider_subscription_id: id, status } = live;
      if (status === 'past_due' || status === 'unpaid') await this.provider.cancelNow(id);
      else await this.provider.cancelAtPeriodEnd(id);
      await this.note(access, 'subscription.cancelled', live.id);
      await this.sync.run(access.orgId);
    }
    return await this.read(access);
  }

  async resume(access: OrgAccess): Promise<Billing> {
    const live = await this.requireOwn(access.orgId);
    if (live.cancel_at_period_end) {
      await this.provider.keep(live.provider_subscription_id);
      await this.note(access, 'subscription.resumed', live.id);
      await this.sync.run(access.orgId);
    }
    return await this.read(access);
  }

  private async prepareChange(orgId: string, choice: ChoosePlan) {
    const live = await this.requireOwn(orgId);
    if (live.status === 'past_due' || live.status === 'unpaid') {
      throw new AppError('rule_violated', 'A payment is late. Settle it before changing the plan');
    }
    if (live.cancel_at_period_end) {
      throw new AppError('rule_violated', 'This plan is cancelled. Resume it before changing it');
    }
    const price = await this.findPrice(choice);
    const seats = await this.db.tenant(bySystem(orgId), (tx) => countSeats(tx, orgId));
    return { live, price, seats };
  }

  private async findPrice({ plan, interval }: ChoosePlan): Promise<ProviderPrice> {
    // Asked anew, not from memory: the price that people pay must be the present one.
    const found = (await this.provider.listPrices([plan])).find((price) => price.interval === interval);
    if (!found) throw new AppError('invalid_reference', 'That plan cannot be bought online');
    return found;
  }

  /** The subscription, if the owner may change it here. */
  private async requireOwn(orgId: string): Promise<Live & { provider_subscription_id: string }> {
    const live = await this.db.tenant(bySystem(orgId), (tx) => readLive(tx, orgId));
    const id = live?.provider_subscription_id;
    if (!live || !id) throw new AppError('not_found', 'There is no paid plan');
    if (!live.self_service) {
      throw new AppError('rule_violated', 'This plan was arranged with us. Contact us to change it');
    }
    return { ...live, provider_subscription_id: id };
  }

  /** Who pays, as the provider knows them. Also makes sure that we know about their latest purchase. */
  private async readyCustomer({ orgId, userId }: OrgAccess): Promise<string> {
    const known = await this.readCustomer(orgId);
    if (known) {
      try {
        await this.sync.run(orgId);
        return known.id;
      } catch (error) {
        // Happens when test data is erased at the provider. A new customer does no harm while nothing is paid.
        if (!(error instanceof UnknownCustomer)) throw error;
      }
    }
    const person = await this.db.tenant(bySystem(orgId), (tx) =>
      tx
        .selectFrom('organizations as o')
        .innerJoin('identity.users as u', (join) => join.on('u.id', '=', userId))
        .select(['o.name', 'u.email'])
        .where('o.id', '=', orgId)
        .executeTakeFirstOrThrow(),
    );
    const email = person.email ?? '';
    const customerId = await this.provider.createCustomer({
      ...{ orgId, name: person.name, email },
      insteadOf: known?.id ?? null,
    });
    return await this.db.tenant(bySystem(orgId), async (tx) => {
      const row = { provider_customer_id: customerId, billing_email: email, synced_at: null };
      await tx
        .insertInto('billing_customers')
        .values({ org_id: orgId, ...row })
        .onConflict((conflict) =>
          conflict
            .column('org_id')
            .doUpdateSet(row)
            .where('billing_customers.provider_customer_id', '=', known?.id ?? ''),
        )
        .execute();
      // Two people may have come here together. Both continue with the one that was saved.
      const saved = await tx
        .selectFrom('billing_customers')
        .select('provider_customer_id')
        .where('org_id', '=', orgId)
        .executeTakeFirstOrThrow();
      return saved.provider_customer_id;
    });
  }

  private async readCustomer(orgId: string): Promise<{ id: string } | undefined> {
    return await this.db.tenant(bySystem(orgId), (tx) =>
      tx
        .selectFrom('billing_customers')
        .select('provider_customer_id as id')
        .where('org_id', '=', orgId)
        .executeTakeFirst(),
    );
  }

  /** Who asked for it. What came of it is recorded when it is copied from the provider. */
  private async note(
    { orgId, userId }: OrgAccess,
    action: string,
    subscriptionId: string | null,
    metadata = {},
  ): Promise<void> {
    const target = subscriptionId
      ? { targetType: 'subscription', targetId: subscriptionId }
      : { targetType: 'organization', targetId: orgId };
    await this.db.tenant(bySystem(orgId), (tx) =>
      recordAudit(tx, { orgId, actorUserId: userId, action, ...target, metadata }),
    );
  }
}

type Live = NonNullable<Awaited<ReturnType<typeof readLive>>>;

/** The subscription that is not over. It may still be unpaid, or granted by hand. */
export async function readLive(tx: TenantTx, orgId: string) {
  const row = await tx
    .selectFrom('subscriptions as s')
    .innerJoin('plans as p', 'p.key', 's.plan_key')
    .select(['s.id', 's.provider_subscription_id', 's.plan_key', 'p.name as plan_name', 's.status'])
    .select(['s.self_service', 's.billing_interval', 's.currency', 's.unit_amount_minor', 's.seats'])
    .select(['s.current_period_end', 's.trial_ends_at', 's.cancel_at_period_end'])
    .where('s.org_id', '=', orgId)
    .where('s.status', '<>', 'cancelled')
    .executeTakeFirst();
  return row ?? null;
}

/** Active members. Invitations take a seat of the plan, but cost nothing until someone accepts. */
export async function countSeats(tx: TenantTx, orgId: string): Promise<number> {
  const { seats } = await tx
    .selectFrom('organization_members')
    .select(sql<number>`count(*)::int`.as('seats'))
    .where('org_id', '=', orgId)
    .where('status', '=', 'active')
    .executeTakeFirstOrThrow();
  return Math.max(seats, 1);
}

async function readTrialDays(tx: TenantTx, orgId: string): Promise<number> {
  const earlier = await tx
    .selectFrom('subscriptions')
    .select('id')
    .where('org_id', '=', orgId)
    .where('provider_subscription_id', 'is not', null)
    .limit(1)
    .executeTakeFirst();
  return earlier ? 0 : trialDays;
}

function toSubscription(live: Live): Subscription {
  const { billing_interval: interval, currency, unit_amount_minor: amount } = live;
  return {
    plan: { key: live.plan_key, name: live.plan_name },
    status: live.status as Subscription['status'],
    price:
      interval !== null && currency !== null && amount !== null
        ? { interval: interval as 'month' | 'year', currency, amountMinor: Number(amount) }
        : null,
    seats: live.seats,
    periodEndsAt: live.current_period_end?.toISOString() ?? null,
    trialEndsAt: live.trial_ends_at?.toISOString() ?? null,
    endsAtPeriodEnd: live.cancel_at_period_end,
    selfService: live.self_service,
  };
}
