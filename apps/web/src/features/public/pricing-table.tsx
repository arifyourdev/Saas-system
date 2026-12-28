'use client';

import type { BillingInterval, Plan } from '@saas/contracts';
import { useState } from 'react';

import { ButtonLink } from '@/ui/button';
import { IntervalSwitch, PlanCard } from '../billing/plan-card';

export function PricingTable({ plans }: { plans: Plan[] }) {
  const [interval, setInterval] = useState<BillingInterval>('month');
  return (
    <div className="grid gap-5">
      {plans.some(({ prices }) => prices.length > 0) ? (
        <div className="flex justify-center">
          <IntervalSwitch plans={plans} value={interval} onChange={setInterval} />
        </div>
      ) : null}
      <ul className="grid gap-4 md:grid-cols-3">
        {plans.map((plan) => (
          <PlanCard key={plan.key} plan={plan} interval={interval} level={2}>
            {plan.key === 'free' ? (
              <ButtonLink look="primary" href="/register">
                Create an account
              </ButtonLink>
            ) : null}
          </PlanCard>
        ))}
      </ul>
    </div>
  );
}
