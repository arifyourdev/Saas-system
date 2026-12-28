import { randomBytes } from 'node:crypto';
import { createServer, type IncomingMessage, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';

import type Stripe from 'stripe';

/** The only key it accepts. */
export const stripeKey = 'sk_test_imitation';
export const proMonth = 1200;
export const proYear = 12000;

type Fields = Record<string, any>;
interface Known {
  subscriptions: Stripe.Subscription;
  invoices: Stripe.Invoice;
  customers: Stripe.Customer;
  prices: Stripe.Price;
  products: Stripe.Product;
  sessions: Stripe.Checkout.Session;
  intents: Stripe.PaymentIntent;
  configurations: Stripe.BillingPortal.Configuration;
}
type Store = { [Kind in keyof Known]: Map<string, Known[Kind]> };

/** A refusal in Stripe's format. */
class Refusal extends Error {
  constructor(
    readonly status: number,
    readonly type: string,
    readonly code: string,
  ) {
    super(code);
  }
}

const now = (): number => Math.floor(Date.now() / 1000);
const day = 86_400;
const newId = (prefix: string): string => `${prefix}_${randomBytes(12).toString('hex')}`;
/** The parts of a request arrive as text, or as nothing at all. */
const text = (value: unknown): string => (typeof value === 'string' ? value : '');
const payer = ({ customer }: { customer: unknown }): string => text(customer);
function itemOf({ items }: Stripe.Subscription): Stripe.SubscriptionItem {
  const [item] = items.data;
  if (!item) throw new Error('every subscription here has one item');
  return item;
}
const list = (data: unknown[]): object => ({ object: 'list', data, has_more: false, url: '' });

/**
 * Behaves like the small part of Stripe that we use, over HTTP and with memory, so that tests run the real client
 * library and can follow a subscription for months. stripe-contract.test.ts compares what we send with Stripe's
 * own description. Under /test it does what customers and time do.
 */
export class FakeStripe {
  readonly #store: Store = {
    subscriptions: new Map(),
    invoices: new Map(),
    customers: new Map(),
    prices: new Map(),
    products: new Map(),
    sessions: new Map(),
    intents: new Map(),
    configurations: new Map(),
  };
  readonly #events: { customer: string; event: object }[] = [];
  readonly #requests: { customer: string; call: string }[] = [];
  readonly #repeated = new Map<string, object>();
  /** Customers whose bank refuses, and customers or invoices about which answers take long. */
  readonly #refused = new Set<string>();
  readonly #slow = new Map<string, number>();
  /** Requests that fail for a while with a status, as `customer request`. */
  readonly #broken = new Map<string, number>();
  #server: Server | undefined;
  #latest = 0;

  async start(port = 0): Promise<string> {
    for (const [plan, month, year] of [['pro', proMonth, proYear] as const]) {
      this.call('POST', '/v1/products', { id: `plan_${plan}`, name: plan });
      for (const [interval, unit_amount] of Object.entries({ month, year })) {
        this.call('POST', '/v1/prices', {
          ...{ product: `plan_${plan}`, currency: 'usd', unit_amount, recurring: { interval } },
          lookup_key: `${plan}_${interval}`,
        });
      }
    }
    this.call('POST', '/v1/billing_portal/configurations', { metadata: { app: 'saas' }, features: {} });

    this.#server = createServer((request, response) => {
      void this.answer(request).then(({ status, body }) => {
        response.writeHead(status, { 'content-type': 'application/json', 'request-id': newId('req') });
        response.end(JSON.stringify(body));
      });
    });
    await new Promise<void>((done) => this.#server?.listen(port, '127.0.0.1', done));
    return `http://127.0.0.1:${(this.#server.address() as AddressInfo).port}`;
  }

  stop(): void {
    this.#server?.close();
    this.#server?.closeAllConnections();
  }

  private async answer(request: IncomingMessage): Promise<{ status: number; body: object }> {
    const url = new URL(request.url ?? '/', 'http://x');
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const sent = Buffer.concat(chunks).toString();
    const isTest = url.pathname.startsWith('/test/');
    try {
      if (!isTest && request.headers.authorization !== `Bearer ${stripeKey}`) {
        throw new Refusal(401, 'invalid_request_error', 'invalid_api_key');
      }
      const fields = isTest && sent ? (JSON.parse(sent) as Fields) : parseForm(sent || url.search.slice(1));
      const key = request.headers['idempotency-key'];
      const earlier = typeof key === 'string' ? this.#repeated.get(key) : undefined;
      if (earlier) return { status: 200, body: earlier };
      // A copy, so that a slow answer tells how things were when it was asked for.
      const body = structuredClone(this.call(request.method ?? '', url.pathname, fields));
      if (typeof key === 'string') this.#repeated.set(key, body);
      const wait = isTest ? 0 : this.#slow.get(text(fields['customer'] ?? fields['invoice']));
      if (wait) await sleep(wait);
      return { status: 200, body };
    } catch (error) {
      if (!(error instanceof Refusal)) throw error;
      const { status, type, code } = error;
      return { status, body: { error: { type, code, message: `refused: ${code}` } } };
    }
  }

  /** Seconds, like Stripe's, but never the same twice, so that tests know which came first. */
  private created(): number {
    return (this.#latest = Math.max(now(), this.#latest + 1));
  }

  private find<Kind extends keyof Known>(kind: Kind, id: string): Known[Kind] {
    const found = this.#store[kind].get(id);
    if (!found) throw new Refusal(404, 'invalid_request_error', 'resource_missing');
    return found;
  }

  private emit(type: string, object: { id: string; object: string }, customer: string): void {
    const event = { id: newId('evt'), object: 'event', type, created: now(), data: { object } };
    this.#events.push({ customer, event: structuredClone(event) });
  }

  private call(method: string, path: string, fields: Fields): object {
    const [, area = '', ...rest] = path.split('/');
    if (area === 'test') return this.happen(rest[0] ?? '', fields);
    const nested = ['checkout', 'billing_portal'].includes(rest[0] ?? '');
    const kind = nested ? rest.splice(0, 2).join('/') : (rest.shift() ?? '');
    const [id, action] = rest;
    const route = `${method} ${kind}${id && id !== 'create_preview' ? '/:id' : ''}${action ? `/${action}` : ''}`;
    const invoice = this.#store.invoices.get(text(fields['invoice']));
    const about = fields['customer'] ?? invoice?.customer ?? (kind === 'customers' && id);
    const owner = about || (id?.startsWith('sub_') && this.#store.subscriptions.get(id)?.customer);
    this.#requests.push({ customer: String(owner), call: route });
    const broken = this.#broken.get(`${String(owner)} ${route}`);
    if (broken) throw new Refusal(broken, 'api_error', 'broken');
    const { subscriptions, invoices, customers, prices, products, sessions, intents, configurations } =
      this.#store;
    const of = <T extends { customer: unknown }>(all: Map<string, T>): T[] =>
      [...all.values()].filter((one) => one.customer === fields['customer']).reverse();

    switch (id === 'create_preview' ? 'POST preview' : route) {
      case 'POST products': {
        const product = { object: 'product', active: true, ...fields } as unknown as Stripe.Product;
        products.set(product.id, product);
        return product;
      }
      case 'GET products/:id':
        return this.find('products', id ?? '');
      case 'POST prices': {
        const price = {
          ...{ id: newId('price'), object: 'price', active: true, currency: fields['currency'] },
          ...{ product: fields['product'], lookup_key: fields['lookup_key'] },
          unit_amount: Number(fields['unit_amount']),
          recurring: { interval_count: 1, ...fields['recurring'] },
        } as unknown as Stripe.Price;
        prices.set(price.id, price);
        return price;
      }
      case 'GET prices':
        return list(
          [...prices.values()].filter(({ lookup_key }) =>
            (fields['lookup_keys'] as unknown[]).includes(lookup_key),
          ),
        );
      case 'POST customers': {
        const customer = { id: newId('cus'), object: 'customer', ...fields } as unknown as Stripe.Customer;
        customers.set(customer.id, customer);
        return customer;
      }
      case 'GET customers/:id':
        return this.find('customers', id ?? '');
      case 'GET subscriptions':
        return list(of(subscriptions));
      case 'GET subscriptions/:id':
        return this.find('subscriptions', id ?? '');
      case 'POST subscriptions/:id':
        return this.updateSubscription(this.find('subscriptions', id ?? ''), fields);
      case 'DELETE subscriptions/:id':
        return this.end(this.find('subscriptions', id ?? ''));
      case 'POST checkout/sessions': {
        this.find('customers', text(fields['customer']));
        const session = {
          ...{
            id: newId('cs_test'),
            object: 'checkout.session',
            status: 'open',
            created: this.created(),
            ...fields,
          },
          expires_at: now() + day,
        } as unknown as Stripe.Checkout.Session;
        session.url = `https://checkout.stripe.example/${session.id}`;
        sessions.set(session.id, session);
        return session;
      }
      case 'GET checkout/sessions':
        return list(of(sessions).filter((one) => one.status === fields['status']));
      case 'POST checkout/sessions/:id/expire': {
        const session = this.find('sessions', id ?? '');
        if (session.status !== 'open') throw new Refusal(400, 'invalid_request_error', 'not_open');
        session.status = 'expired';
        return session;
      }
      case 'POST billing_portal/configurations': {
        const made = { id: newId('bpc'), active: true, ...fields };
        const configuration = made as unknown as Stripe.BillingPortal.Configuration;
        configurations.set(configuration.id, configuration);
        return configuration;
      }
      case 'GET billing_portal/configurations':
        return list([...configurations.values()]);
      case 'POST billing_portal/sessions':
        this.find('configurations', text(fields['configuration']));
        return {
          url: `https://billing.stripe.example/${this.find('customers', text(fields['customer'])).id}`,
        };
      case 'GET invoices':
        return list(of(invoices).slice(0, Number(fields['limit'])));
      case 'GET invoices/:id':
        return this.find('invoices', id ?? '');
      case 'POST preview': {
        const subscription = this.find('subscriptions', text(fields['subscription']));
        const total = this.difference(subscription, fields['subscription_details'].items[0] as Fields);
        return { currency: 'usd', total, amount_due: Math.max(total, 0) };
      }
      case 'GET invoice_payments':
        return list(
          [...intents.values()]
            .filter((intent) => intent.metadata['invoice'] === fields['invoice'])
            .map((intent) => ({ payment: { type: 'payment_intent', payment_intent: intent } })),
        );
      default:
        throw new Refusal(404, 'invalid_request_error', `unknown_route ${route}`);
    }
  }

  /** What customers, banks and time do. */
  private happen(what: string, fields: Fields): object {
    const { id = '', customer = '' } = fields as { id?: string; customer?: string };
    switch (what) {
      case 'events':
        return this.#events.filter((one) => one.customer === customer).map(({ event }) => event);
      case 'requests':
        return this.#requests.filter((one) => one.customer === customer).map(({ call }) => call);
      case 'refuse':
        this.#refused[fields['on'] ? 'add' : 'delete'](customer);
        return {};
      case 'slow':
        this.#slow.set(id, Number(fields['ms']));
        return {};
      case 'break':
        this.#broken.set(`${customer} ${text(fields['request'])}`, Number(fields['status']));
        return {};
      case 'settle': {
        const invoice = this.find('invoices', id);
        const intent = [...this.#store.intents.values()].find(({ metadata }) => metadata['invoice'] === id);
        Object.assign(invoice, { status: 'paid', amount_paid: invoice.amount_due });
        Object.assign(intent ?? {}, { status: 'succeeded', last_payment_error: null });
        return invoice;
      }
      case 'delete-customer': {
        const gone = { id: customer, object: 'customer', deleted: true };
        this.#store.customers.set(customer, gone as unknown as Stripe.Customer);
        this.emit('customer.deleted', gone, customer);
        return {};
      }
      case 'forget-customer':
        this.#store.customers.delete(customer);
        return {};
      case 'pay':
        return this.pay(this.find('sessions', id));
      case 'renew': {
        const subscription = this.find('subscriptions', id);
        const item = itemOf(subscription);
        const paid = !this.#refused.has(payer(subscription));
        item.current_period_start = item.current_period_end;
        item.current_period_end += 30 * day;
        const amount = (item.price.unit_amount ?? 0) * (item.quantity ?? 1);
        subscription.status = paid ? 'active' : 'past_due';
        const invoice = this.bill(subscription, amount, paid);
        this.emit('customer.subscription.updated', subscription, payer(subscription));
        return invoice;
      }
      case 'change': {
        const subscription = Object.assign(
          this.find('subscriptions', id),
          fields['to'] as Partial<Stripe.Subscription>,
        );
        this.emit(String(fields['as'] ?? 'customer.subscription.updated'), subscription, payer(subscription));
        return subscription;
      }
      case 'end':
        return this.end(this.find('subscriptions', id));
      case 'refund': {
        const intent = this.find('intents', id);
        const charge = intent.latest_charge as Stripe.Charge;
        charge.amount_refunded += Number(fields['amount']);
        charge.refunded = charge.amount_refunded === intent.amount;
        this.emit('charge.refunded', charge, payer(charge));
        return charge;
      }
      default:
        throw new Refusal(404, 'invalid_request_error', 'unknown_test_action');
    }
  }

  private pay(session: Stripe.Checkout.Session): object {
    if (session.status !== 'open') throw new Refusal(400, 'invalid_request_error', 'not_open');
    session.status = 'complete';
    const customer = payer(session);
    const { line_items, subscription_data } = session as unknown as Fields;
    const price = this.find('prices', text(line_items[0].price));
    const quantity = Number(line_items[0].quantity);
    const trial = Number(subscription_data.trial_period_days ?? 0);
    const end = now() + (trial || (price.recurring?.interval === 'year' ? 365 : 30)) * day;
    const id = newId('sub');
    const subscription = {
      ...{
        id,
        object: 'subscription',
        customer,
        created: this.created(),
        metadata: subscription_data.metadata,
      },
      ...{ status: trial ? 'trialing' : 'active', trial_end: trial ? end : null },
      ...{ cancel_at_period_end: false, cancel_at: null, canceled_at: null, ended_at: null },
      pending_invoice_item_interval: subscription_data.pending_invoice_item_interval ?? null,
      items: list([
        { id: newId('si'), price, quantity, current_period_start: now(), current_period_end: end },
      ]),
    } as unknown as Stripe.Subscription;
    this.#store.subscriptions.set(id, subscription);
    this.emit('customer.subscription.created', subscription, customer);
    this.bill(subscription, trial ? 0 : (price.unit_amount ?? 0) * quantity, true);
    return subscription;
  }

  private bill(subscription: Stripe.Subscription, total: number, paid: boolean): Stripe.Invoice {
    const customer = payer(subscription);
    const id = newId('in');
    const due = Math.max(total, 0);
    const invoice = {
      ...{ id, object: 'invoice', customer, created: now(), currency: 'usd', number: `T-${id.slice(-6)}` },
      ...{ status: paid ? 'paid' : 'open', subtotal: total, total, total_taxes: null },
      ...{ amount_due: due, amount_paid: paid ? due : 0, due_date: null },
      parent: { type: 'subscription_details', subscription_details: { subscription: subscription.id } },
      status_transitions: { finalized_at: now(), paid_at: paid ? now() : null },
      invoice_pdf: `https://pay.stripe.example/${id}/pdf`,
      hosted_invoice_url: `https://pay.stripe.example/${id}`,
    } as unknown as Stripe.Invoice;
    this.#store.invoices.set(id, invoice);
    if (due > 0) {
      const intent = {
        ...{ id: newId('pi'), object: 'payment_intent', customer, amount: due, currency: 'usd' },
        ...{ created: now(), metadata: { invoice: id } },
        status: paid ? 'succeeded' : 'requires_payment_method',
        last_payment_error: paid ? null : { code: 'card_declined', decline_code: 'stolen_card' },
      } as unknown as Stripe.PaymentIntent;
      intent.latest_charge = {
        ...{ id: newId('ch'), object: 'charge', customer, payment_intent: intent.id, amount: due },
        ...{ amount_refunded: 0, refunded: false, disputed: false },
        failure_code: paid ? null : 'card_declined',
        payment_method_details: { type: 'card', card: { brand: 'visa', last4: '4242' } },
      } as unknown as Stripe.Charge;
      this.#store.intents.set(intent.id, intent);
    }
    this.emit('invoice.finalized', invoice, customer);
    this.emit(paid ? 'invoice.paid' : 'invoice.payment_failed', invoice, customer);
    return invoice;
  }

  private updateSubscription(subscription: Stripe.Subscription, fields: Fields): Stripe.Subscription {
    if (subscription.status === 'canceled') {
      throw new Refusal(404, 'invalid_request_error', 'resource_missing');
    }
    const customer = payer(subscription);
    if (fields['cancel_at_period_end'] !== undefined) {
      subscription.cancel_at_period_end = fields['cancel_at_period_end'] === 'true';
    }
    if (fields['cancel_at'] === '') subscription.cancel_at = null;
    if (fields['pending_invoice_item_interval'] !== undefined) {
      subscription.pending_invoice_item_interval = fields['pending_invoice_item_interval'] || null;
    }
    const change = fields['items']?.[0] as Fields | undefined;
    if (change) {
      const difference = this.difference(subscription, change);
      const isDue = fields['proration_behavior'] === 'always_invoice' && subscription.status !== 'trialing';
      const refused = isDue && difference > 0 && this.#refused.has(customer);
      if (refused && fields['payment_behavior'] === 'error_if_incomplete') {
        throw new Refusal(402, 'card_error', 'card_declined');
      }
      const item = itemOf(subscription);
      if (change['price']) item.price = this.find('prices', text(change['price']));
      if (change['quantity']) item.quantity = Number(change['quantity']);
      if (isDue && difference !== 0) this.bill(subscription, difference, !refused);
      if (refused) subscription.status = 'past_due';
    }
    this.emit('customer.subscription.updated', subscription, customer);
    return subscription;
  }

  /** Without counting days: the whole new price minus the whole old one. */
  private difference(subscription: Stripe.Subscription, change: Fields): number {
    const item = itemOf(subscription);
    if (change['id'] !== item.id) throw new Refusal(400, 'invalid_request_error', 'wrong_item');
    const price = change['price'] ? this.find('prices', text(change['price'])) : item.price;
    const quantity = Number(change['quantity'] ?? item.quantity);
    if (subscription.status === 'trialing') return 0;
    return (price.unit_amount ?? 0) * quantity - (item.price.unit_amount ?? 0) * (item.quantity ?? 1);
  }

  private end(subscription: Stripe.Subscription): Stripe.Subscription {
    if (subscription.status === 'canceled')
      throw new Refusal(404, 'invalid_request_error', 'resource_missing');
    Object.assign(subscription, { status: 'canceled', ended_at: now(), canceled_at: now() });
    this.emit('customer.subscription.deleted', subscription, payer(subscription));
    return subscription;
  }
}

/** `a[b][0][c]=1` as an object, the way Stripe reads it. */
function parseForm(text: string): Fields {
  const result: Fields = {};
  for (const [name, value] of new URLSearchParams(text)) {
    const path = [...name.matchAll(/[^[\]]+/g)].map(([part]) => part);
    let place = result;
    path.forEach((part, index) => {
      if (index === path.length - 1) place[part] = value;
      else place = place[part] ??= /^\d+$/.test(path[index + 1] ?? '') ? [] : {};
    });
  }
  return result;
}
