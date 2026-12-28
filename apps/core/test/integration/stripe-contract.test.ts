import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';

import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'vitest';

import {
  PaymentProvider,
  type ProviderPrice,
} from '../../src/modules/billing/infrastructure/payment-provider.js';
import { setUpPayments } from '../../src/modules/billing/infrastructure/set-up-payments.js';
import { urls } from './support.js';

/**
 * Sends every request that we make to Stripe's own mock server, which knows the whole API description and refuses
 * unknown or badly formed parameters. Its answers are fixed examples, so they are changed on the way back where our
 * code needs something to work with. What we make of answers is tested in billing.test.ts.
 */
const seen: { call: string; status: number; answer: string }[] = [];
let change: (call: string, answer: string) => { status?: number; answer: string } | null = () => null;
const between = createServer((request, response) => {
  void (async () => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    const { method = '', url = '', headers } = request;
    const given = await fetch(`${urls.stripeMock}${url}`, {
      method,
      headers: {
        authorization: headers.authorization ?? '',
        'content-type': 'application/x-www-form-urlencoded',
        'stripe-version': String(headers['stripe-version']),
      },
      ...(chunks.length > 0 && { body: Buffer.concat(chunks) }),
    });
    const answer = await given.text();
    const call = `${method} ${new URL(url, urls.stripeMock).pathname}`;
    seen.push({ call, status: given.status, answer });
    const changed = given.ok ? change(call, answer) : null;
    response.writeHead(changed?.status ?? given.status, { 'content-type': 'application/json' });
    response.end(changed?.answer ?? answer);
  })();
});

let config: {
  STRIPE_SECRET_KEY: string;
  STRIPE_API_URL: string;
  STRIPE_AUTOMATIC_TAX: boolean;
  WEB_URL: string;
};
let provider: PaymentProvider;
beforeAll(async () => {
  await new Promise<void>((done) => between.listen(0, '127.0.0.1', done));
  config = {
    STRIPE_SECRET_KEY: 'sk_test_123',
    STRIPE_API_URL: `http://127.0.0.1:${(between.address() as AddressInfo).port}`,
    STRIPE_AUTOMATIC_TAX: true,
    WEB_URL: 'https://app.example',
  };
  provider = new PaymentProvider(config);
});
afterAll(() => {
  between.close();
  between.closeAllConnections();
});
beforeEach(() => {
  seen.length = 0;
  change = () => null;
});

const orgId = '0198b6f0-0000-7000-8000-000000000000';
const price = (interval: 'month' | 'year'): ProviderPrice => ({
  ...{ id: 'price_1', plan: 'pro', interval, currency: 'usd', amountMinor: 1200 },
});
const ourProduct = (answer: string): string =>
  answer.replaceAll(/"product": ?"\w+"/g, '"product":"plan_pro"');
const emptyList = '{"object":"list","data":[],"has_more":false,"url":"/"}';

/** Runs it and returns the requests. What our code makes of the example answers does not matter here. */
async function requestsOf(work: () => Promise<unknown>): Promise<string[]> {
  await work();
  for (const { call, status, answer } of seen) expect(status, `${call}: ${answer}`).toBe(200);
  return seen.map(({ call }) => call);
}

describe('Stripe accepts what we send', () => {
  beforeEach(() => {
    change = (call, answer) => (call.includes('/subscriptions') ? { answer: ourProduct(answer) } : null);
  });

  test('for a purchase', async () => {
    change = (call) => (call === 'GET /v1/prices' ? { answer: emptyList } : null);
    expect(await requestsOf(() => provider.listPrices(['pro', 'enterprise']))).toEqual(['GET /v1/prices']);
    seen.length = 0;
    const customer = { orgId, name: 'Acme', email: 'owner@acme.example', insteadOf: null };
    expect(await requestsOf(() => provider.createCustomer(customer))).toEqual(['POST /v1/customers']);
    for (const [interval, trialDays] of [
      ['month', 14],
      ['year', 0],
    ] as const) {
      seen.length = 0;
      const order = { customerId: 'cus_1', orgId, price: price(interval), seats: 3, trialDays };
      const calls = await requestsOf(() => provider.createCheckout(order));
      expect(calls.slice(0, 2)).toEqual(['POST /v1/checkout/sessions', 'GET /v1/checkout/sessions']);
    }
  });

  test('to close an older payment page', async () => {
    const page = (id: string, created: number) => ({ id, created, url: 'https://x.example', expires_at: 1 });
    change = (call) =>
      call === 'GET /v1/checkout/sessions'
        ? { answer: JSON.stringify({ ...JSON.parse(emptyList), data: [page('cs_1', 1), page('cs_2', 2)] }) }
        : null;
    const order = { customerId: 'cus_1', orgId, price: price('month'), seats: 1, trialDays: 0 };
    expect(await requestsOf(() => provider.createCheckout(order))).toContain(
      'POST /v1/checkout/sessions/cs_1/expire',
    );
  });

  test('for the customer portal', async () => {
    change = (call, answer) =>
      call === 'GET /v1/billing_portal/configurations'
        ? { answer: answer.replaceAll(/"metadata": ?(\{\}|null)/g, '"metadata":{"app":"saas"}') }
        : null;
    expect(await requestsOf(() => provider.createPortal('cus_1', orgId))).toEqual([
      'GET /v1/billing_portal/configurations',
      'POST /v1/billing_portal/sessions',
    ]);
  });

  test.each<[string, () => Promise<unknown>, string[]]>([
    ['new number of seats', () => provider.setSeats('sub_1', 4), ['GET', 'POST']],
    ['monthly price', () => provider.changePrice('sub_1', price('month'), 4), ['GET', 'POST']],
    ['yearly price', () => provider.changePrice('sub_1', price('year'), 4), ['GET', 'POST']],
    ['cancellation', () => provider.cancelAtPeriodEnd('sub_1'), ['POST']],
    ['cancellation at once', () => provider.cancelNow('sub_1'), ['DELETE']],
    ['cancellation that is taken back', () => provider.keep('sub_1'), ['GET', 'POST']],
  ])('for a %s', async (_name, work, methods) => {
    expect(await requestsOf(work)).toEqual(methods.map((method) => `${method} /v1/subscriptions/sub_1`));
  });

  test('to take back a cancellation on a chosen day', async () => {
    change = (call, answer) =>
      call.startsWith('GET')
        ? { answer: JSON.stringify({ ...JSON.parse(answer), cancel_at_period_end: false, cancel_at: 1 }) }
        : null;
    expect(await requestsOf(() => provider.keep('sub_1'))).toHaveLength(2);
  });

  test('to see what a change costs', async () => {
    expect(await requestsOf(() => provider.previewPrice('sub_1', price('year'), 2))).toEqual([
      'GET /v1/subscriptions/sub_1',
      'POST /v1/invoices/create_preview',
    ]);
  });

  test('to read customers, invoices and payments', async () => {
    const calls = await requestsOf(async () => {
      await provider.readCustomer('cus_1');
      await provider.readInvoice('in_1');
      await provider.readRecentInvoices('cus_1');
      await provider.readInvoiceLinks('in_1');
    });
    expect(calls).toEqual(expect.arrayContaining(['GET /v1/customers/cus_1', 'GET /v1/subscriptions']));
    expect(calls).toEqual(expect.arrayContaining(['GET /v1/invoices', 'GET /v1/invoices/in_1']));
  });

  test('to read the payments of an invoice', async () => {
    change = (call, answer) =>
      call === 'GET /v1/invoices/in_1'
        ? { answer: JSON.stringify({ ...JSON.parse(answer), status: 'paid' }) }
        : null;
    expect(await requestsOf(() => provider.readInvoice('in_1'))).toContain('GET /v1/invoice_payments');
  });

  test('to prepare an empty account', async () => {
    const lines: string[] = [];
    change = (call) => {
      if (call.startsWith('GET /v1/products/')) {
        const error = { type: 'invalid_request_error', code: 'resource_missing', message: 'No such product' };
        return { status: 404, answer: JSON.stringify({ error }) };
      }
      return call.startsWith('GET') ? { answer: emptyList } : null;
    };
    const amounts = { month: 1200, year: 12000 };
    const calls = await requestsOf(() =>
      setUpPayments(config, [{ plan: 'pro', name: 'Pro', currency: 'usd', amounts }], (line) => {
        lines.push(line);
      }),
    );
    expect(calls.filter((call) => call.startsWith('POST'))).toEqual([
      ...['POST /v1/products', 'POST /v1/prices', 'POST /v1/prices'],
      'POST /v1/billing_portal/configurations',
    ]);
    expect(lines.every((line) => line.startsWith('created'))).toBe(true);
  });
});

test('a price that does not fit its name is not sold', async () => {
  const sold = (price: object) => {
    const base = { lookup_key: 'pro_month', product: 'plan_pro', currency: 'usd', unit_amount: 1200 };
    const data = [{ id: 'price_1', ...base, recurring: { interval: 'month', interval_count: 1 }, ...price }];
    change = () => ({ answer: JSON.stringify({ ...JSON.parse(emptyList), data }) });
    return provider.listPrices(['pro']);
  };
  expect(await sold({})).toEqual([price('month')]);
  for (const wrong of [
    { product: 'plan_enterprise' },
    { recurring: { interval: 'year', interval_count: 1 } },
    { recurring: { interval: 'month', interval_count: 3 } },
    { unit_amount: null },
  ]) {
    await expect(sold(wrong)).rejects.toThrow('does not fit its name');
  }
});

test('the mock would notice a wrong parameter', async () => {
  const answer = await fetch(`${urls.stripeMock}/v1/customers`, {
    method: 'POST',
    headers: { authorization: 'Bearer sk_test_123', 'content-type': 'application/x-www-form-urlencoded' },
    body: 'nickname=x',
  });
  expect(answer.status).toBe(400);
});
