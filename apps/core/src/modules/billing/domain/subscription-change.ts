import type { ProviderSubscription } from '../infrastructure/payment-provider.js';

export type Status = ProviderSubscription['status'];

/** What people care about when a subscription changes. */
export interface Standing {
  plan: string;
  status: Status;
  interval: string | null;
  endsAtPeriodEnd: boolean;
}

/** While a late payment is tried again, the plan keeps working. Agrees with app.effective_limits. */
const pays = (standing: Standing | null): boolean =>
  standing !== null && ['trialing', 'active', 'past_due'].includes(standing.status);

/** Each field with its value before and after, for the audit log. Empty if nothing important changed. */
export function compare(before: Standing | null, after: Standing): Record<string, [string, string]> {
  const fields = ['plan', 'status', 'interval', 'endsAtPeriodEnd'] as const;
  return Object.fromEntries(
    fields
      .map((field) => ({ field, from: String(before?.[field]), to: String(after[field]) }))
      .filter(({ from, to }) => from !== to)
      .map(({ field, from, to }) => [field, [from, to]]),
  );
}

/** What the people who manage billing should hear about. */
export function newsOf(
  before: Standing | null,
  after: Standing,
): 'billing.payment_failed' | 'billing.plan_ended' | null {
  if (after.status === 'past_due' && before?.status !== 'past_due') return 'billing.payment_failed';
  return pays(before) && !pays(after) ? 'billing.plan_ended' : null;
}

const day = 24 * 60 * 60 * 1000;
/** The provider reminds us three days before the end. The hour is for clocks that disagree. */
const remindBefore = 3 * day + day / 24;

export const trialEndsSoon = (
  { status, endsAtPeriodEnd, trialEndsAt }: ProviderSubscription,
  now: Date,
): boolean =>
  status === 'trialing' &&
  !endsAtPeriodEnd &&
  trialEndsAt !== null &&
  trialEndsAt.getTime() - now.getTime() <= remindBefore;

/** Ended subscriptions, and the one that counts now. A customer should never have more than one of those. */
export function sortOut(
  all: readonly ProviderSubscription[],
  storedId: string | null,
): { current: ProviderSubscription | null; ended: ProviderSubscription[]; surplus: ProviderSubscription[] } {
  const oldestFirst = all.toSorted((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
  const live = oldestFirst.filter(({ status }) => status !== 'cancelled');
  const current = live.find(({ id }) => id === storedId) ?? live[0] ?? null;
  return {
    current,
    ended: oldestFirst.filter(({ status }) => status === 'cancelled'),
    surplus: live.filter((one) => one !== current),
  };
}
