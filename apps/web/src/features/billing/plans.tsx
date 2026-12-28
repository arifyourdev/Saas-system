'use client';

import type { Billing, BillingInterval, Plan } from '@saas/contracts';
import { useQuery } from '@tanstack/react-query';
import { clsx } from 'clsx';
import { useState } from 'react';

import { ok } from '@/api/client';
import { keys as allKeys } from '@/api/keys';
import { useAction } from '@/api/use-action';
import { formatMoney } from '@/lib/format';
import { useApi } from '@/services';
import { Button } from '@/ui/button';
import { Confirm, useOpen } from '@/ui/dialog';
import { Loaded, Skeleton } from '@/ui/loaded';
import { Notice } from '@/ui/notice';
import { Section } from '@/ui/page';
import { useOrg } from '../org/org-context';
import { IntervalSwitch, PlanCard } from './plan-card';
import { describePrice, priceFor } from './plan-text';

export function Plans({ billing }: { billing: Billing }) {
  const api = useApi();
  const [interval, setInterval] = useState<BillingInterval>(billing.subscription?.price?.interval ?? 'month');
  const plans = useQuery({
    queryKey: allKeys.plans,
    queryFn: async () => (await ok(api.GET('/v1/plans'))).data,
    staleTime: 5 * 60_000,
  });
  return (
    <Section
      title="Plans"
      actions={
        plans.data?.some(({ prices }) => prices.length > 0) ? (
          <IntervalSwitch plans={plans.data} value={interval} onChange={setInterval} />
        ) : null
      }
    >
      {billing.paymentsAvailable ? null : (
        <Notice>Plans cannot be bought here yet, because this installation has no payment provider.</Notice>
      )}
      <Loaded query={plans} skeleton={<Skeleton className="h-64" />}>
        {(list) => (
          <ul className="grid gap-4 md:grid-cols-3">
            {list.map((plan) => (
              <PlanCard key={plan.key} plan={plan} interval={interval}>
                <Choose plan={plan} interval={interval} billing={billing} />
              </PlanCard>
            ))}
          </ul>
        )}
      </Loaded>
    </Section>
  );
}

interface ChooseProps {
  plan: Plan;
  interval: BillingInterval;
  billing: Billing;
}

/** Buys a first plan at the payment provider, or changes the one there is. */
function Choose({ plan, interval, billing }: ChooseProps) {
  const { can } = useOrg();
  const { subscription, trialDays, paymentsAvailable } = billing;
  const price = priceFor(plan, interval);
  const current = subscription?.plan.key ?? billing.plan.key;
  const isCurrent = current === plan.key;
  if (isCurrent && (!subscription || !price || subscription.price?.interval === interval)) {
    return <p className={clsx('flex h-9 items-center font-medium text-brand-ink')}>Your plan</p>;
  }
  if (!can('billing.manage') || !paymentsAvailable || !price) return null;
  if (!subscription) return <Buy plan={plan} interval={interval} trialDays={trialDays} />;
  // What stands in the way is explained above, next to the plan.
  if (!subscription.selfService || subscription.endsAtPeriodEnd) return null;
  if (subscription.status === 'past_due' || subscription.status === 'unpaid') return null;
  return <Change plan={plan} interval={interval} isCurrent={isCurrent} />;
}

function Buy({ plan, interval, trialDays }: { plan: Plan; interval: BillingInterval; trialDays: number }) {
  const { orgId } = useOrg();
  const buy = useAction({
    run: (api) =>
      ok(
        api.POST('/v1/orgs/{orgId}/billing/checkout', {
          params: { path: { orgId } },
          body: { plan: plan.key, interval },
        }),
      ),
    onDone: ({ url }) => {
      window.location.assign(url);
    },
  });
  return (
    <div className="grid gap-1.5">
      <Button
        look="primary"
        pending={buy.isPending || buy.isSuccess}
        onClick={() => {
          buy.mutate();
        }}
      >
        {trialDays > 0 ? `Try ${plan.name} free for ${trialDays} days` : `Buy ${plan.name}`}
      </Button>
      {trialDays > 0 ? (
        <p className="text-[0.8125rem] text-ink-soft">
          We ask for a card now, and charge it after {trialDays} days.
        </p>
      ) : null}
    </div>
  );
}

function Change({
  plan,
  interval,
  isCurrent,
}: {
  plan: Plan;
  interval: BillingInterval;
  isCurrent: boolean;
}) {
  const { orgId, keys } = useOrg();
  const api = useApi();
  const changing = useOpen();
  const body = { plan: plan.key, interval };
  const preview = useQuery({
    queryKey: [...keys.billing, 'preview', body],
    queryFn: () =>
      ok(api.POST('/v1/orgs/{orgId}/billing/plan-preview', { params: { path: { orgId } }, body })),
    enabled: changing.open,
    // It changes a little all the time, and an old amount would be a wrong promise.
    gcTime: 0,
    staleTime: 60_000,
  });
  const change = useAction({
    run: (client) => ok(client.PUT('/v1/orgs/{orgId}/billing/plan', { params: { path: { orgId } }, body })),
    stale: [keys.billing, keys.usage],
    done: `The ${plan.name} plan applies now`,
    onDone: changing.close,
  });
  const price = priceFor(plan, interval);
  const name = isCurrent ? `Pay by the ${interval}` : `Change to ${plan.name}`;
  return (
    <>
      <Button onClick={changing.show}>{name}</Button>
      <Confirm
        {...changing}
        title={`${name}?`}
        confirmLabel={isCurrent ? 'Change payments' : 'Change plan'}
        pending={change.isPending || preview.isPending}
        onConfirm={() => {
          if (preview.data) change.mutate();
        }}
      >
        {price ? <p>{describePrice(price)}, before tax. The change applies at once.</p> : null}
        <Loaded query={preview} skeleton={<Skeleton rows={2} className="h-5" />}>
          {({ currency, dueNowMinor, creditMinor }) => (
            <p>
              {dueNowMinor > 0
                ? `${formatMoney(dueNowMinor, currency)} is charged now. What you already paid for the rest of this period is taken off.`
                : creditMinor > 0
                  ? `Nothing is charged now. ${formatMoney(creditMinor, currency)} that you already paid is used for the next invoices.`
                  : 'Nothing is charged now.'}
            </p>
          )}
        </Loaded>
      </Confirm>
    </>
  );
}
