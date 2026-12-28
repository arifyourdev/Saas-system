import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { Billing, Invoice, Notification, Payment, PlanList } from '@saas/contracts';
import Stripe from 'stripe';
import { beforeAll, beforeEach, describe, expect, inject, test, vi } from 'vitest';

import { BillingSync } from '../../src/modules/billing/application/billing-sync.js';
import { PaymentProvider } from '../../src/modules/billing/infrastructure/payment-provider.js';
import { appendEvent } from '../../src/platform/events/event.js';
import { proMonth, proYear, stripeKey } from './fake-stripe.js';
import {
  addMember,
  admin,
  count,
  createOrgWithRoles,
  everyPage,
  logger,
  mails,
  mailTo,
  openCoreDb,
  setLimit,
  startApi,
  startWorker,
  urls,
  type Org,
} from './support.js';

type Person = Awaited<ReturnType<typeof addMember>>;
type StripeEvent = Pick<Stripe.Event, 'id' | 'type'>;

let app: NestFastifyApplication;
let sync: BillingSync;
let org: Org;
let base: string;
let owner: Person;
const db = openCoreDb();
const day = 86_400_000;

beforeAll(async () => {
  [app] = await Promise.all([startApi(), startWorker()]);
  sync = app.get(BillingSync, { strict: false });
});
beforeEach(async () => {
  org = await createOrgWithRoles();
  base = `/v1/orgs/${org.id}/billing`;
  await Promise.all([setLimit(org.id, 'seats', null), setLimit(org.id, 'projects', null)]);
  owner = await addMember(app, org, 'owner');
});

const pay = async (id: string): Promise<number> =>
  (await fetch(`${urls.payments}/test/pay`, { method: 'POST', body: JSON.stringify({ id }) })).status;
/** What customers, banks and time do at the imitation of Stripe. */
async function at(what: string, fields: object = {}): Promise<any> {
  const response = await fetch(`${urls.payments}/test/${what}`, {
    method: 'POST',
    body: JSON.stringify(fields),
  });
  expect(response.status, what).toBe(200);
  return await response.json();
}
const customerId = async (orgId = org.id): Promise<string> => {
  const { rows } = await admin.query<{ id: string }>(
    'SELECT provider_customer_id AS id FROM core.billing_customers WHERE org_id = $1',
    [orgId],
  );
  return rows[0]?.id ?? '';
};
const subscriptionId = async (): Promise<string> => {
  const { rows } = await admin.query<{ id: string }>(
    `SELECT provider_subscription_id AS id FROM core.subscriptions WHERE org_id = $1 AND status <> 'cancelled'`,
    [org.id],
  );
  return rows[0]?.id ?? '';
};

const secret = inject('keys').STRIPE_WEBHOOK_SECRETS;
const deliver = async (event: object, { signedWith = secret, at = Date.now(), to = app } = {}) => {
  const payload = JSON.stringify(event);
  const signature = Stripe.webhooks.generateTestHeaderString({
    ...{ payload, secret: signedWith, timestamp: Math.floor(at / 1000) },
  });
  const headers = { 'stripe-signature': signature, 'content-type': 'application/json' };
  return await to.inject({ method: 'POST', url: '/v1/webhooks/stripe', payload, headers });
};
const delivered = new Set<string>();
const undelivered = async (): Promise<StripeEvent[]> =>
  ((await at('events', { customer: await customerId() })) as StripeEvent[]).filter(
    ({ id }) => !delivered.has(id),
  );
/** Brings every webhook that is on its way, and waits until the worker is done with them. */
async function webhooksArrive(events?: StripeEvent[]): Promise<void> {
  for (const event of events ?? (await undelivered())) {
    delivered.add(event.id);
    expect((await deliver(event)).statusCode).toBe(200);
  }
  await settled();
}
const settled = () =>
  vi.waitFor(
    async () => {
      const waiting = `core.outbox_events e, unnest($2::text[], $3::text[]) AS c(name, type)
        WHERE e.org_id = $1 AND e.type = c.type AND NOT EXISTS (
          SELECT FROM core.processed_events p WHERE p.consumer = c.name AND p.event_id = e.id)`;
      const work = [
        ...['billing.provider_changed', 'billing.check_due', 'access.changed', 'organization.closed'].map(
          (type) => ['billing', type],
        ),
        ...['billing.payment_failed', 'billing.trial_ending', 'billing.plan_ended', 'usage.warned'].map(
          (type) => ['notify', type],
        ),
        ...['file.ready', 'subscription.changed'].map((type) => ['usage-warning', type]),
      ];
      const [names, types] = [work.map(([name]) => name), work.map(([, type]) => type)];
      expect(await count(waiting, [org.id, names, types])).toBe(0);
    },
    { timeout: 10_000, interval: 20 },
  );

const read = async ({ b }: Person = owner): Promise<Billing> => {
  const { status, body } = await b.get(base);
  expect(status, JSON.stringify(body)).toBe(200);
  return body as Billing;
};
const openCheckout = async (interval = 'month', { b }: Person = owner): Promise<string> => {
  const { status, body } = await b.post(`${base}/checkout`, { plan: 'pro', interval });
  expect(status, JSON.stringify(body)).toBe(201);
  return String(body.url).split('/').at(-1) ?? '';
};
/** Pays, and waits until the plan applies. Without a trial, the first payment happens at once. */
async function buy({ interval = 'month', trial = false } = {}): Promise<string> {
  if (!trial) await hadPlanBefore();
  await at('pay', { id: await openCheckout(interval) });
  await webhooksArrive();
  return await subscriptionId();
}
const hadPlanBefore = () =>
  admin.query(
    `INSERT INTO core.subscriptions (org_id, plan_key, status, provider_subscription_id, cancelled_at)
     VALUES ($1, 'pro', 'cancelled', $2, now())`,
    [org.id, `sub_old${randomUUID()}`],
  );
const limitOf = async (metric: string): Promise<number | null> => {
  const { rows } = await admin.query<{ max: string | null }>(
    'SELECT max_value AS max FROM app.effective_limits($1) WHERE metric = $2',
    [org.id, metric],
  );
  return rows[0]?.max == null ? null : Number(rows[0].max);
};
const auditOf = async (action: string) =>
  (
    await admin.query<{ actor: string | null; type: string; metadata: object }>(
      `SELECT actor_user_id AS actor, actor_type AS type, metadata FROM core.audit_logs
       WHERE org_id = $1 AND action = $2 ORDER BY id`,
      [org.id, action],
    )
  ).rows;
const news = async ({ b }: Person): Promise<Notification[]> =>
  (await b.get(`/v1/orgs/${org.id}/notifications`)).body.data as Notification[];
const requests = async (): Promise<string[]> =>
  (await at('requests', { customer: await customerId() })) as string[];

describe('buying a plan', () => {
  test('starts a trial that applies as soon as Stripe tells us', async () => {
    await addMember(app, org, 'member');
    const before = await read();
    expect(before).toEqual({
      plan: { key: 'free', name: 'Free' },
      subscription: null,
      trialDays: 14,
      billingEmail: null,
      paymentsAvailable: true,
    });
    const freeSpace = (await limitOf('storage_bytes')) ?? 0;

    const page = await openCheckout();
    expect(await read()).toEqual({ ...before, billingEmail: owner.email });
    await at('pay', { id: page });
    expect((await read()).plan.key).toBe('free');
    await webhooksArrive();

    const { plan, subscription, trialDays } = await read();
    expect([plan.key, trialDays]).toEqual(['pro', 0]);
    expect(subscription).toEqual({
      plan: { key: 'pro', name: 'Pro' },
      status: 'trialing',
      price: { interval: 'month', currency: 'usd', amountMinor: proMonth },
      seats: 2,
      periodEndsAt: expect.any(String),
      trialEndsAt: subscription?.periodEndsAt,
      endsAtPeriodEnd: false,
      selfService: true,
    });
    const left = Date.parse(subscription?.trialEndsAt ?? '') - Date.now();
    expect(left / day).toBeCloseTo(14, 1);
    expect(await limitOf('storage_bytes')).toBeGreaterThan(freeSpace);

    expect(await auditOf('subscription.checkout_started')).toEqual([
      { actor: owner.userId, type: 'user', metadata: { plan: 'pro', interval: 'month' } },
    ]);
    expect(await auditOf('subscription.changed')).toEqual([
      {
        ...{ actor: null, type: 'system' },
        metadata: {
          ...{ plan: ['undefined', 'pro'], status: ['undefined', 'trialing'] },
          ...{ interval: ['undefined', 'month'], endsAtPeriodEnd: ['undefined', 'false'] },
        },
      },
    ]);
  });

  test('has no second trial, and only one page to pay on', async () => {
    await hadPlanBefore();
    const first = await openCheckout('year');
    const second = await openCheckout('year');
    expect([await pay(first), await pay(second)]).toEqual([400, 200]);

    // Paid, but the webhook is still on its way. Buying again must not be possible even now.
    const again = await owner.b.post(`${base}/checkout`, { plan: 'pro', interval: 'month' });
    expect([again.status, again.body.code]).toEqual([422, 'rule_violated']);
    expect((await read()).subscription).toMatchObject({
      status: 'active',
      trialEndsAt: null,
      price: { interval: 'year', amountMinor: proYear },
    });
  });

  test('is refused for plans that have no price', async () => {
    for (const plan of ['free', 'enterprise', 'gold']) {
      const { status, body } = await owner.b.post(`${base}/checkout`, { plan, interval: 'month' });
      expect([status, body.code], plan).toEqual([422, 'invalid_reference']);
    }
    expect(await customerId()).toBe('');
  });

  test('gives two people who start together the same customer', async () => {
    const second = await addMember(app, org, 'owner');
    const pages = await Promise.all([openCheckout('month', owner), openCheckout('month', second)]);
    expect(await count('core.billing_customers WHERE org_id = $1', [org.id])).toBe(1);
    const paid = await Promise.all(pages.map((id) => pay(id)));
    expect(paid.sort()).toEqual([200, 400]);
  });

  test('can be repeated safely by a client that lost the answer', async () => {
    const send = () =>
      owner.b.send(...(['POST', `${base}/checkout`, { plan: 'pro', interval: 'month' }] as const), {
        'idempotency-key': `buy-${org.id}`,
      });
    const [first, second] = [await send(), await send()];
    expect(second.body).toEqual(first.body);
    expect(second.headers['idempotency-replayed']).toBe('true');
  });

  test('can be tried again with the same key after Stripe had a problem', async () => {
    await openCheckout();
    const customer = await customerId();
    const request = 'POST checkout/sessions';
    const send = () => {
      const choice = { plan: 'pro', interval: 'month' };
      return owner.b.send('POST', `${base}/checkout`, choice, { 'idempotency-key': `again-${org.id}` });
    };
    await at('break', { customer, request, status: 500 });
    const failed = await send();
    expect([failed.status, failed.body.code]).toEqual([503, 'unavailable']);
    await at('break', { customer, request, status: 0 });
    expect((await send()).status).toBe(201);
  });

  test('continues with a new customer if Stripe has forgotten the old one', async () => {
    await openCheckout();
    const old = await customerId();
    await at('forget-customer', { customer: old });
    await openCheckout();
    expect(await customerId()).not.toBe(old);
  });
});

describe('a webhook', () => {
  test('is refused unless Stripe signed it a moment ago', async () => {
    await openCheckout();
    const event = {
      ...{ id: `evt_${randomUUID()}`, object: 'event', type: 'customer.updated' },
      data: { object: { id: await customerId(), object: 'customer' } },
    };
    const url = '/v1/webhooks/stripe';
    const refused = [
      await deliver(event, { signedWith: 'whsec_wrong' }),
      await deliver(event, { at: Date.now() - 6 * 60_000 }),
      await app.inject({ method: 'POST', url, payload: event }),
      await app.inject({ method: 'POST', url, payload: event, headers: { 'stripe-signature': 'x' } }),
      await app.inject({ method: 'POST', url }),
    ];
    for (const answer of refused) {
      expect([answer.statusCode, answer.json<{ code: string }>().code]).toEqual([400, 'malformed_request']);
    }
    expect(await count('core.webhook_events WHERE provider_event_id = $1', [event.id])).toBe(0);
    expect((await deliver(event)).statusCode).toBe(200);
    expect(await count('core.webhook_events WHERE provider_event_id = $1', [event.id])).toBe(1);
  });

  test('may be signed with either secret while they are being exchanged', async () => {
    const both = await startApi({ STRIPE_WEBHOOK_SECRETS: `whsec_next,${secret}` });
    const event = { id: 'evt_1', type: 'x', data: { object: { object: 'customer', id: 'cus_nobody' } } };
    for (const signedWith of [secret, 'whsec_next']) {
      expect((await deliver(event, { signedWith, to: both })).statusCode).toBe(200);
    }
    expect((await deliver(event, { signedWith: 'whsec_next' })).statusCode).toBe(400);
  });

  test('counts once, however often it comes', async () => {
    await buy();
    const changes = () =>
      count(`core.outbox_events WHERE org_id = $1 AND type = 'billing.provider_changed'`, [org.id]);
    const before = await changes();
    const data = { object: { id: await customerId(), object: 'customer' } };
    const event = { id: `evt_${randomUUID()}`, type: 'customer.updated', data };
    const answers = await Promise.all([deliver(event), deliver(event), deliver(event)]);
    expect(answers.map(({ statusCode }) => statusCode)).toEqual([200, 200, 200]);
    expect(await changes()).toBe(before + 1);
  });

  test('may come late and in the wrong order', async () => {
    const id = await buy();
    await at('refuse', { customer: await customerId(), on: true });
    await at('renew', { id });
    await at('refuse', { customer: await customerId(), on: false });
    await at('renew', { id });
    await webhooksArrive((await undelivered()).reverse());
    expect((await read()).subscription?.status).toBe('active');
    const statuses = (await everyPage<Invoice>(owner.b, `${base}/invoices`)).map(({ status }) => status);
    expect(statuses.sort()).toEqual(['open', 'paid', 'paid']);
  });

  test('about somebody else, or something we do not use, is accepted and forgotten', async () => {
    await openCheckout();
    const customer = await customerId();
    const unknown = { object: 'invoice', id: 'in_1', customer: 'cus_of_another_product' };
    for (const event of [
      { id: `evt_${randomUUID()}`, type: 'invoice.paid', data: { object: unknown } },
      { id: `evt_${randomUUID()}`, type: 'invoice.sent', data: { object: { ...unknown, customer } } },
      { id: `evt_${randomUUID()}`, type: 'invoice.paid', data: { object: { object: 'invoice' } } },
    ]) {
      expect((await deliver(event)).statusCode).toBe(200);
      expect(await count('core.webhook_events WHERE provider_event_id = $1', [event.id])).toBe(0);
    }
  });
});

describe('copying from Stripe', () => {
  test('ignores an answer that was overtaken by a newer one', async () => {
    const id = await buy();
    const customer = await customerId();
    await at('refuse', { customer, on: true });
    const invoice = await at('renew', { id });
    // The older one has read everything before the payment succeeds, but gets its last answer after the newer one.
    await at('slow', { id: invoice.id, ms: 800 });
    const asked = (await requests()).length;
    const older = sync.run(org.id, 'recent');
    await vi.waitUntil(async () => (await requests()).slice(asked).includes('GET invoice_payments'));
    await vi.waitUntil(async () => (await requests()).slice(asked).includes('GET subscriptions'));
    await at('slow', { id: invoice.id, ms: 0 });
    await at('settle', { id: invoice.id });
    await at('change', { id, to: { status: 'active' } });
    await sync.run(org.id, 'recent');
    await older;
    expect((await read()).subscription?.status).toBe('active');
    const of = async (what: string) =>
      (await everyPage<Invoice | Payment>(owner.b, `${base}/${what}`)).map(({ status }) => status).sort();
    expect([await of('invoices'), await of('payments')]).toEqual([
      ['paid', 'paid'],
      ['succeeded', 'succeeded'],
    ]);
  });

  test('finds by itself what no webhook told', async () => {
    const id = await buy();
    await at('renew', { id });
    await at('end', { id });
    const check = { type: 'billing.check_due', orgId: org.id, aggregateId: org.id, payload: {} };
    await db.tenant({ orgId: org.id, userId: null }, (tx) => appendEvent(tx, check));
    await settled();
    expect(await read()).toMatchObject({ plan: { key: 'free' }, subscription: null, trialDays: 0 });
    expect(await everyPage<Invoice>(owner.b, `${base}/invoices`)).toHaveLength(2);
  });

  test('counts a trial that began and ended before we heard of it', async () => {
    const page = await openCheckout();
    const { id } = await at('pay', { id: page });
    await at('end', { id });
    await webhooksArrive();
    expect(await read()).toMatchObject({ plan: { key: 'free' }, subscription: null, trialDays: 0 });
  });

  test('does not take an unknown customer for a cancellation', async () => {
    await buy();
    await at('forget-customer', { customer: await customerId() });
    await expect(sync.run(org.id)).rejects.toThrow('does not know customer');
    expect((await read()).plan.key).toBe('pro');
  });

  test('ends the plan of a customer that was deleted at Stripe', async () => {
    await buy();
    await at('delete-customer', { customer: await customerId() });
    await webhooksArrive();
    expect((await read()).subscription).toBeNull();
  });

  test('keeps the first of two subscriptions and tells us about the other', async () => {
    await hadPlanBefore();
    const page = await openCheckout();
    const provider = app.get(PaymentProvider, { strict: false });
    const [price] = await provider.listPrices(['pro']);
    if (!price) throw new Error('no price');
    await at('pay', { id: page });
    const order = { customerId: await customerId(), orgId: org.id, price, seats: 1, trialDays: 0 };
    const { url } = await provider.createCheckout(order);
    const surplus = await at('pay', { id: url.split('/').at(-1) });
    const log = vi.spyOn(logger, 'error');
    await webhooksArrive();
    expect((await read()).subscription?.status).toBe('active');
    expect(await subscriptionId()).not.toBe(surplus.id);
    expect(log).toHaveBeenCalledWith(
      expect.objectContaining({ orgId: org.id, surplus: [surplus.id] }),
      expect.stringContaining('more than one subscription'),
    );
    log.mockRestore();
  });
});

describe('a running plan', () => {
  test('is paid for as many members as there are', async () => {
    const id = await buy();
    const member = await addMember(app, org, 'member');
    const path = `/v1/orgs/${org.id}/members/${member.userId}`;
    const set = async (status: string) => {
      const { version } = (await owner.b.get(path)).body as { version: number };
      const done = await owner.b.send('PATCH', path, { status }, { 'if-match': `"${version}"` });
      expect(done.status).toBe(200);
      await settled();
      return (await read()).subscription?.seats;
    };
    expect(await set('suspended')).toBe(1);
    expect(await set('active')).toBe(2);
    const { items } = await at('change', { id, to: {} });
    expect(items.data[0].quantity).toBe(2);
    // Not something that anyone did to the plan, so not in the audit log.
    expect(await auditOf('subscription.changed')).toHaveLength(1);
  });

  test('changes at once, after showing what that costs', async () => {
    const id = await buy();
    const yearly = { plan: 'pro', interval: 'year' };
    const preview = await owner.b.post(`${base}/plan-preview`, yearly);
    expect([preview.status, preview.body]).toEqual([
      200,
      { currency: 'usd', dueNowMinor: proYear - proMonth, creditMinor: 0 },
    ]);
    expect((await read()).subscription?.price?.interval).toBe('month');

    const changed = await owner.b.send('PUT', `${base}/plan`, yearly);
    expect([changed.status, changed.body.subscription.price]).toEqual([
      200,
      { interval: 'year', currency: 'usd', amountMinor: proYear },
    ]);
    expect(await auditOf('subscription.plan_chosen')).toEqual([
      {
        ...{ actor: owner.userId, type: 'user' },
        metadata: { plan: ['pro', 'pro'], interval: ['month', 'year'] },
      },
    ]);
    await webhooksArrive();
    const totals = (await everyPage<Invoice>(owner.b, `${base}/invoices`)).map((one) => one.totalMinor);
    expect(totals.sort((a, b) => a - b)).toEqual([proMonth, proYear - proMonth]);
    // Members who join are billed every month and not at the end of the year.
    expect((await at('change', { id, to: {} })).pending_invoice_item_interval.interval).toBe('month');
    const back = await owner.b.post(`${base}/plan-preview`, { plan: 'pro', interval: 'month' });
    expect(back.body).toEqual({ currency: 'usd', dueNowMinor: 0, creditMinor: proYear - proMonth });

    // Asking for what is already there changes nothing, so it can be repeated.
    const asked = (await requests()).length;
    expect((await owner.b.send('PUT', `${base}/plan`, yearly)).status).toBe(200);
    expect((await requests()).length).toBe(asked);
  });

  test('stays as it is if the payment for a change is refused', async () => {
    await buy();
    await at('refuse', { customer: await customerId(), on: true });
    const { status, body } = await owner.b.send('PUT', `${base}/plan`, { plan: 'pro', interval: 'year' });
    expect([status, body.code]).toEqual([402, 'payment_failed']);
    expect(JSON.stringify(body)).not.toMatch(/stripe|declined/i);
    expect((await read()).subscription?.price?.interval).toBe('month');
    expect(await auditOf('subscription.plan_chosen')).toEqual([]);
  });

  test('can be cancelled, kept after all, and in the end is over', async () => {
    const admins = await addMember(app, org, 'admin');
    const id = await buy();
    const post = async (what: string) => {
      const { status, body } = await owner.b.post(`${base}/${what}`);
      expect(status, JSON.stringify(body)).toBe(200);
      return body as Billing;
    };
    expect(await post('cancel')).toMatchObject({
      plan: { key: 'pro' },
      subscription: { endsAtPeriodEnd: true },
    });
    expect((await post('cancel')).subscription?.endsAtPeriodEnd).toBe(true);
    const change = await owner.b.send('PUT', `${base}/plan`, { plan: 'pro', interval: 'year' });
    expect(change.body.code).toBe('rule_violated');
    expect((await post('resume')).subscription?.endsAtPeriodEnd).toBe(false);
    await post('cancel');
    expect(await auditOf('subscription.cancelled')).toHaveLength(2);
    expect(await auditOf('subscription.resumed')).toHaveLength(1);

    await at('end', { id });
    await webhooksArrive();
    expect(await read()).toMatchObject({ plan: { key: 'free' }, subscription: null });
    expect(await news(owner)).toMatchObject([
      { type: 'billing.plan_ended', plan: 'Pro', actor: null, project: null, task: null },
    ]);
    // An admin can look at billing but do nothing about it.
    expect(await news(admins)).toEqual([]);
    for (const what of ['cancel', 'resume', 'portal']) {
      const { status } = await owner.b.post(`${base}/${what}`);
      expect(status, what).toBe(what === 'portal' ? 201 : 404);
    }
  });

  test('taken back even if it was to end on a chosen day', async () => {
    const id = await buy();
    await at('change', { id, to: { cancel_at: Math.floor(Date.now() / 1000) + 86_400 } });
    await webhooksArrive();
    expect((await read()).subscription?.endsAtPeriodEnd).toBe(true);
    expect((await owner.b.post(`${base}/resume`)).body.subscription.endsAtPeriodEnd).toBe(false);
  });

  test('works on while a late payment is tried again, and not after that', async () => {
    const id = await buy();
    const space = await limitOf('storage_bytes');
    await at('refuse', { customer: await customerId(), on: true });
    await at('renew', { id });
    await webhooksArrive();
    expect(await read()).toMatchObject({ plan: { key: 'pro' }, subscription: { status: 'past_due' } });
    expect(await limitOf('storage_bytes')).toBe(space);
    expect((await news(owner)).map(({ type }) => type)).toEqual(['billing.payment_failed']);
    const mail = await mailTo(owner.email, /payment/i);
    expect(mail.Text).toContain('A payment for the Pro plan failed');
    expect(mail.Text).toContain(`/orgs/${org.id}/settings/billing`);
    const change = await owner.b.send('PUT', `${base}/plan`, { plan: 'pro', interval: 'year' });
    expect(change.body.code).toBe('rule_violated');

    await at('change', { id, to: { status: 'unpaid' } });
    await webhooksArrive();
    expect(await read()).toMatchObject({ plan: { key: 'free' }, subscription: { status: 'unpaid' } });
    expect(await limitOf('storage_bytes')).toBeLessThan(space ?? 0);
    expect((await news(owner)).map(({ type }) => type)).toEqual([
      ...['billing.plan_ended', 'billing.payment_failed'],
    ]);

    // Nothing is paid for, so there is no end of a period to wait for.
    expect((await owner.b.post(`${base}/cancel`)).body.subscription).toBeNull();
    expect((await at('change', { id, to: {} })).status).toBe('canceled');
  });

  test('announces the end of a trial once', async () => {
    const id = await buy({ trial: true });
    expect(await news(owner)).toEqual([]);
    const trial_end = Math.floor((Date.now() + 3 * day) / 1000);
    const as = 'customer.subscription.trial_will_end';
    await at('change', { id, to: { trial_end }, as });
    await webhooksArrive();
    await at('change', { id, to: {}, as });
    await webhooksArrive();
    expect(await news(owner)).toMatchObject([
      { type: 'billing.trial_ending', plan: 'Pro', endsAt: new Date(trial_end * 1000).toISOString() },
    ]);
    const { Text } = await mailTo(owner.email, /trial/i);
    expect(Text).toContain('payment begins');
  });

  test('is cancelled when the organization closes', async () => {
    const id = await buy();
    const closed = await owner.b.send('DELETE', `/v1/orgs/${org.id}`, undefined, { 'if-match': '"1"' });
    expect(closed.status, JSON.stringify(closed.body)).toBeLessThan(300);
    await settled();
    expect((await at('change', { id, to: {} })).status).toBe('canceled');
    expect((await mails(owner.email)).filter(({ Subject }) => /plan/i.test(Subject))).toEqual([]);
  });

  test('that was arranged by hand is shown, but not changed here', async () => {
    const id = await buy();
    const price = { id: 'price_x', product: 'plan_enterprise', currency: 'eur', unit_amount: null };
    const subscription = await at('change', { id, to: {} });
    const items = { data: [{ ...subscription.items.data[0], price, quantity: 50 }] };
    await at('change', { id, to: { metadata: {}, items } });
    await webhooksArrive();
    expect(await read()).toMatchObject({
      plan: { key: 'enterprise' },
      subscription: { price: null, seats: 50, selfService: false },
    });
    for (const [method, what] of [
      ['POST', 'cancel'],
      ['POST', 'plan-preview'],
      ['PUT', 'plan'],
    ] as const) {
      const body = what === 'cancel' ? {} : { plan: 'pro', interval: 'month' };
      const answer = await owner.b.send(method, `${base}/${what}`, body);
      expect([answer.status, answer.body.code], what).toEqual([422, 'rule_violated']);
    }
    expect((await requests()).filter((call) => call.startsWith('POST subscriptions'))).toEqual([]);
  });
});

describe('invoices and payments', () => {
  test('are listed, filtered and linked', async () => {
    const id = await buy();
    const paid = await at('renew', { id });
    await at('refuse', { customer: await customerId(), on: true });
    const open = await at('renew', { id });
    await webhooksArrive();

    const invoices = await everyPage<Invoice>(owner.b, `${base}/invoices`);
    expect(invoices).toHaveLength(3);
    expect(invoices.find(({ number }) => number === paid.number)).toEqual({
      ...{ id: expect.any(String), number: paid.number, status: 'paid', currency: 'usd' },
      ...{ subtotalMinor: proMonth, taxMinor: 0, totalMinor: proMonth, amountPaidMinor: proMonth },
      ...{ issuedAt: expect.any(String), dueAt: null, paidAt: expect.any(String) },
    });
    const unpaid = (await owner.b.get(`${base}/invoices?status=open`)).body.data as Invoice[];
    expect(unpaid.map(({ number }) => number)).toEqual([open.number]);
    const links = await owner.b.get(`${base}/invoices/${unpaid[0]?.id}/links`);
    expect(links.body).toEqual({ pdfUrl: open.invoice_pdf, pageUrl: open.hosted_invoice_url });

    expect(await everyPage<Payment>(owner.b, `${base}/payments`)).toHaveLength(3);
    const failed = (await owner.b.get(`${base}/payments?status=failed`)).body.data as Payment[];
    expect(failed).toEqual([
      {
        ...{ id: expect.any(String), invoiceId: unpaid[0]?.id, status: 'failed', currency: 'usd' },
        ...{ amountMinor: proMonth, refundedMinor: 0, failureCode: 'card_declined' },
        ...{ card: { brand: 'visa', last4: '4242' }, at: expect.any(String) },
      },
    ]);
  });

  test('show refunds', async () => {
    await buy();
    const { rows } = await admin.query<{ id: string }>(
      'SELECT provider_payment_id AS id FROM core.payments WHERE org_id = $1',
      [org.id],
    );
    const statuses: [string, number][] = [];
    for (const amount of [200, proMonth - 200]) {
      await at('refund', { id: rows[0]?.id, amount });
      await webhooksArrive();
      const [payment] = await everyPage<Payment>(owner.b, `${base}/payments`);
      statuses.push([payment?.status ?? '', payment?.refundedMinor ?? 0]);
    }
    expect(statuses).toEqual([
      ['partially_refunded', 200],
      ['refunded', proMonth],
    ]);
  });
});

describe('without the payment provider', () => {
  test('everything but buying works while it is away', async () => {
    await buy();
    const alone = await startApi({ STRIPE_API_URL: 'http://127.0.0.1:9' });
    const at = {
      get: (url: string) => alone.inject({ url, headers: { authorization: `Bearer ${owner.b.token}` } }),
    };
    expect((await at.get(base)).json()).toMatchObject({ plan: { key: 'pro' }, paymentsAvailable: true });
    expect((await at.get(`${base}/invoices`)).json<{ data: Invoice[] }>().data).toHaveLength(1);
    const { data } = (await at.get('/v1/plans')).json<PlanList>();
    expect(data.map(({ prices }) => prices)).toEqual([[], [], []]);
    const answer = await alone.inject({
      ...{ method: 'POST', url: `${base}/portal`, payload: {} },
      headers: { authorization: `Bearer ${owner.b.token}` },
    });
    expect([answer.statusCode, answer.json<{ code: string }>().code]).toEqual([503, 'unavailable']);
  });

  test('or before it is set up', async () => {
    const without = await startApi({ STRIPE_SECRET_KEY: '', STRIPE_WEBHOOK_SECRETS: '' });
    const headers = { authorization: `Bearer ${owner.b.token}` };
    const billing = await without.inject({ url: base, headers });
    expect(billing.json()).toMatchObject({ plan: { key: 'free' }, paymentsAvailable: false });
    const payload = { plan: 'pro', interval: 'month' };
    const buying = await without.inject({ method: 'POST', url: `${base}/checkout`, payload, headers });
    expect(buying.statusCode).toBe(503);
    expect((await deliver({}, { to: without })).statusCode).toBe(404);
  });
});

test('the public list shows what can be bought', async () => {
  const { body } = await owner.b.get('/v1/plans');
  const prices = Object.fromEntries((body as PlanList).data.map((plan) => [plan.key, plan.prices]));
  expect(prices).toEqual({
    free: [],
    pro: [
      { interval: 'month', currency: 'usd', amountMinor: proMonth },
      { interval: 'year', currency: 'usd', amountMinor: proYear },
    ],
    enterprise: [],
  });
});

test('errors from Stripe carry nothing about the customer', async () => {
  const config = { STRIPE_API_URL: urls.payments, WEB_URL: 'https://app.example' };
  const provider = new PaymentProvider({ ...config, STRIPE_SECRET_KEY: stripeKey });
  const wrongKey = new PaymentProvider({ ...config, STRIPE_SECRET_KEY: 'sk_test_wrong' });
  const caught = async (work: Promise<unknown>): Promise<Error> => {
    try {
      await work;
    } catch (error) {
      return error as Error;
    }
    throw new Error('did not fail');
  };
  const missing = await caught(provider.cancelNow('sub_secret'));
  expect(missing.message).toMatch(/^Stripe refused: StripeInvalidRequestError resource_missing \(status 404/);
  const refused = await caught(wrongKey.readCustomer('cus_secret'));
  expect((refused.cause as Error).message).toMatch(/status 401/);
  const customer = await provider.createCustomer({
    ...{ orgId: randomUUID(), name: 'N', email: 'e@people.example', insteadOf: null },
  });
  await at('break', { customer, request: 'GET customers/:id', status: 429 });
  // The worker puts the event off for this long.
  expect(await caught(provider.readCustomer(customer))).toMatchObject({ retryAfterSeconds: 1 });
  expect(refused).not.toMatchObject({ retryAfterSeconds: 1 });
  for (const error of [missing, refused]) {
    const all = JSON.stringify([error, error.message, error.stack, String(error.cause)]);
    expect(all).not.toMatch(/sub_secret|cus_secret|sk_test/);
    expect(Object.keys(error)).not.toContain('raw');
  }
});

describe('a warning that the storage fills up', () => {
  const fill = async (bytes: number): Promise<void> => {
    const project = await owner.b.post(`/v1/orgs/${org.id}/projects`, { name: 'Files' });
    const projectId = project.body.id as string;
    const url = `/v1/orgs/${org.id}/projects/${projectId}/tasks`;
    const taskId = (await owner.b.post(url, { title: 'T' })).body.id as string;
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO core.attachments
         (org_id, task_id, uploaded_by, file_name, content_type, size_bytes, storage_key, scan_status)
       VALUES ($1, $2, $3, 'a', 'text/plain', $4, $5, 'clean') RETURNING id`,
      [org.id, taskId, owner.userId, bytes, `org/${org.id}/${randomUUID()}`],
    );
    const payload = { projectId, taskId, actorUserId: owner.userId };
    const event = { type: 'file.ready', orgId: org.id, aggregateId: rows[0]?.id ?? '', payload };
    await db.tenant({ orgId: org.id, userId: null }, (tx) => appendEvent(tx, event));
    await settled();
  };

  test('comes at 80 percent, once a month, to those who see billing', async () => {
    const [manager, member] = [await addMember(app, org, 'admin'), await addMember(app, org, 'member')];
    await setLimit(org.id, 'storage_bytes', 1000);
    await fill(799);
    expect(await news(owner)).toEqual([]);
    await fill(1);
    expect(await news(owner)).toHaveLength(1);
    await fill(100);
    for (const person of [owner, manager]) {
      expect(await news(person)).toMatchObject([{ type: 'usage.warned', metric: 'storage_bytes' }]);
    }
    expect(await news(member)).toEqual([]);
    expect((await mailTo(manager.email, /80%/)).Text).toContain('More than 80% of the storage is used');
  });

  test('never comes without a limit', async () => {
    await setLimit(org.id, 'storage_bytes', null);
    await fill(1_000_000);
    expect(await news(owner)).toEqual([]);
  });
});
