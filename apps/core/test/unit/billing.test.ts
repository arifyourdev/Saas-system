import { afterEach, describe, expect, test, vi } from 'vitest';

import { Prices } from '../../src/modules/billing/application/prices.js';
import {
  compare,
  newsOf,
  sortOut,
  trialEndsSoon,
  type Standing,
  type Status,
} from '../../src/modules/billing/domain/subscription-change.js';
import type {
  PaymentProvider,
  ProviderSubscription,
} from '../../src/modules/billing/infrastructure/payment-provider.js';
import { createLogger } from '../../src/platform/logging/logger.js';

const standing = (status: Status): Standing => ({
  ...{ plan: 'pro', status, interval: 'month', endsAtPeriodEnd: false },
});
const now = new Date('2027-01-01T12:00:00Z');
const inHours = (hours: number): Date => new Date(now.getTime() + hours * 3_600_000);
const subscription = (change: Partial<ProviderSubscription> = {}): ProviderSubscription => ({
  ...{ id: 'sub_1', productId: 'plan_pro', status: 'active', selfService: true, price: null, seats: 1 },
  ...{ periodStart: null, periodEnd: null, trialEndsAt: null, endsAtPeriodEnd: false },
  ...{ cancelledAt: null, createdAt: now },
  ...change,
});

test('a comparison names only what changed', () => {
  const before = standing('trialing');
  expect(compare(before, before)).toEqual({});
  expect(compare(before, { ...before, status: 'active', endsAtPeriodEnd: true })).toEqual({
    status: ['trialing', 'active'],
    endsAtPeriodEnd: ['false', 'true'],
  });
  expect(Object.keys(compare(null, before))).toEqual(['plan', 'status', 'interval', 'endsAtPeriodEnd']);
});

test.each<[Status | null, Status, ReturnType<typeof newsOf>]>([
  [null, 'trialing', null],
  [null, 'active', null],
  ['trialing', 'active', null],
  ['trialing', 'past_due', 'billing.payment_failed'],
  ['active', 'past_due', 'billing.payment_failed'],
  ['past_due', 'past_due', null],
  ['past_due', 'active', null],
  ['past_due', 'unpaid', 'billing.plan_ended'],
  ['active', 'cancelled', 'billing.plan_ended'],
  // It was over before, so it is not news again.
  ['unpaid', 'cancelled', null],
  ['unpaid', 'active', null],
  ['unpaid', 'past_due', 'billing.payment_failed'],
])('from %s to %s people hear %s', (before, after, news) => {
  expect(newsOf(before && standing(before), standing(after))).toBe(news);
});

test('a trial ends soon when three days are left, unless nothing will be charged', () => {
  const trial = (hours: number, change = {}) =>
    trialEndsSoon(subscription({ status: 'trialing', trialEndsAt: inHours(hours), ...change }), now);
  expect([trial(72), trial(73), trial(74), trial(1)]).toEqual([true, true, false, true]);
  expect(trial(1, { endsAtPeriodEnd: true })).toBe(false);
  expect(trial(1, { status: 'active' })).toBe(false);
});

describe('of several subscriptions', () => {
  const old = subscription({ id: 'old', createdAt: inHours(-2) });
  const young = subscription({ id: 'young', createdAt: inHours(-1) });
  const over = subscription({ id: 'over', status: 'cancelled', createdAt: inHours(-3) });

  test('the one we already know counts, or else the oldest', () => {
    expect(sortOut([young, old, over], null)).toEqual({ current: old, ended: [over], surplus: [young] });
    expect(sortOut([young, old], 'young')).toEqual({ current: young, ended: [], surplus: [old] });
    expect(sortOut([young, old], 'gone').current).toBe(old);
  });

  test('one that is over never counts', () => {
    expect(sortOut([over, young], 'over')).toEqual({ current: young, ended: [over], surplus: [] });
    expect(sortOut([over], 'over')).toEqual({ current: null, ended: [over], surplus: [] });
    expect(sortOut([], 'over')).toEqual({ current: null, ended: [], surplus: [] });
  });
});

describe('prices for the public page', () => {
  afterEach(() => vi.useRealTimers());
  const known = [{ id: 'p', plan: 'pro', interval: 'month', currency: 'usd', amountMinor: 1 }];
  const start = (listPrices: () => Promise<unknown>, available = true) => {
    vi.useFakeTimers();
    const provider = { available, listPrices } as unknown as PaymentProvider;
    return new Prices(provider, createLogger('test', 'silent'));
  };

  test('are asked for once in five minutes, however many people look', async () => {
    const ask = vi.fn(() => Promise.resolve(known));
    const prices = start(ask);
    const answers = await Promise.all([prices.list(['pro']), prices.list(['pro'])]);
    expect(answers).toEqual([known, known]);
    vi.advanceTimersByTime(4 * 60_000);
    await prices.list(['pro']);
    expect(ask).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(60_000);
    await prices.list(['pro']);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  test('stay as they were while the provider is away', async () => {
    const ask = vi.fn(() => Promise.resolve(known));
    const prices = start(ask);
    await prices.list(['pro']);
    ask.mockRejectedValue(new Error('away'));
    vi.advanceTimersByTime(5 * 60_000);
    expect(await prices.list(['pro'])).toEqual(known);
    expect(await prices.list(['pro'])).toEqual(known);
    expect(ask).toHaveBeenCalledTimes(2);
    vi.advanceTimersByTime(30_000);
    await prices.list(['pro']);
    expect(ask).toHaveBeenCalledTimes(3);
  });

  test('are not asked for without a provider', async () => {
    const ask = vi.fn(() => Promise.resolve(known));
    expect(await start(ask, false).list(['pro'])).toEqual([]);
    expect(ask).not.toHaveBeenCalled();
  });
});
