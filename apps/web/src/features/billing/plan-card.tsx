import type { BillingInterval, Plan } from '@saas/contracts';
import { clsx } from 'clsx';
import { Check } from 'lucide-react';
import type { ReactNode } from 'react';

import { formatMoney } from '@/lib/format';
import { describeLimits, intervalNames, priceFor, yearlySaving } from './plan-text';

interface PlanCardProps {
  plan: Plan;
  interval: BillingInterval;
  /** Of its heading, so that the page has no gap in its outline. */
  level?: 2 | 3;
  /** What can be done with it. */
  children?: ReactNode;
}

export function PlanCard({ plan, interval, level = 3, children }: PlanCardProps) {
  const Heading = level === 2 ? 'h2' : 'h3';
  const price = priceFor(plan, interval);
  return (
    <li className="flex flex-col gap-5 rounded-xl border border-line bg-panel p-5 sm:p-6">
      <div className="grid gap-1">
        <Heading className="font-semibold">{plan.name}</Heading>
        {price ? (
          <p>
            <span className="text-2xl font-semibold tracking-tight">
              {formatMoney(price.amountMinor, price.currency)}
            </span>{' '}
            <span className="text-ink-soft">per member and {interval}, before tax</span>
          </p>
        ) : (
          <p className="text-2xl font-semibold tracking-tight">
            {plan.key === 'free' ? 'No charge' : 'On request'}
          </p>
        )}
      </div>
      <ul className="grid flex-1 content-start gap-1.5">
        {describeLimits(plan.limits).map((limit) => (
          <li key={limit} className="flex items-start gap-2">
            <Check aria-hidden className="mt-0.5 size-4 shrink-0 text-good" />
            {limit}
          </li>
        ))}
      </ul>
      {children}
    </li>
  );
}

interface IntervalSwitchProps {
  plans: Plan[];
  value: BillingInterval;
  onChange: (interval: BillingInterval) => void;
}

export function IntervalSwitch({ plans, value, onChange }: IntervalSwitchProps) {
  const saving = Math.max(0, ...plans.map((plan) => yearlySaving(plan) ?? 0));
  return (
    <div
      role="group"
      aria-label="How often you pay"
      className="flex rounded-md border border-line-strong/60 bg-panel p-0.5"
    >
      {(['month', 'year'] as const).map((interval) => (
        <button
          key={interval}
          type="button"
          aria-pressed={value === interval}
          className={clsx(
            'h-7 rounded-sm px-2.5 font-medium pointer-coarse:h-10',
            value === interval ? 'bg-brand-wash text-brand-ink' : 'text-ink-soft hover:text-ink',
          )}
          onClick={() => {
            onChange(interval);
          }}
        >
          {intervalNames[interval]}
          {interval === 'year' && saving > 0 ? `, ${saving}% less` : ''}
        </button>
      ))}
    </div>
  );
}
