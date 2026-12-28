'use client';

import type { Billing } from '@saas/contracts';
import { useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';

import { ok } from '@/api/client';
import { useAction } from '@/api/use-action';
import { formatBytes, formatMoney, formatMomentDay, formatNumber, plural } from '@/lib/format';
import { useApi } from '@/services';
import { Badge, type Tone } from '@/ui/badge';
import { Button } from '@/ui/button';
import { Confirm, useOpen } from '@/ui/dialog';
import { Loaded, Skeleton } from '@/ui/loaded';
import { Meter } from '@/ui/meter';
import { Notice } from '@/ui/notice';
import { Panel, Section } from '@/ui/page';
import { Title } from '@/ui/title';
import { useOrg } from '../org/org-context';
import { Invoices } from './invoices';
import { Plans } from './plans';

/** The payment provider tells the server about a purchase, usually before the browser is back, but not always. */
const waitForPurchaseMs = 60_000;

export function BillingPage() {
  const api = useApi();
  const { orgId, keys } = useOrg();
  const result = useSearchParams().get('checkout');
  const [waiting, setWaiting] = useState(result === 'done');
  const billing = useQuery({
    queryKey: keys.billing,
    queryFn: () => ok(api.GET('/v1/orgs/{orgId}/billing', { params: { path: { orgId } } })),
    refetchInterval: ({ state }) => (waiting && !state.data?.subscription ? 3_000 : false),
  });
  useEffect(() => {
    if (!waiting) return undefined;
    const timer = setTimeout(() => {
      setWaiting(false);
    }, waitForPurchaseMs);
    return () => {
      clearTimeout(timer);
    };
  }, [waiting]);
  return (
    <>
      <Title text="Plan and billing" />
      <Loaded query={billing} skeleton={<Skeleton rows={3} className="h-28" />}>
        {(data) => (
          <>
            {result === 'done' ? <Bought arrived={data.subscription !== null} waiting={waiting} /> : null}
            {result === 'cancelled' && !data.subscription ? (
              <Notice announce>Nothing was bought. You can choose a plan whenever you like.</Notice>
            ) : null}
            <CurrentPlan billing={data} />
            <UsageSection />
            <Plans billing={data} />
            {data.billingEmail === null ? null : <Invoices />}
          </>
        )}
      </Loaded>
    </>
  );
}

function Bought({ arrived, waiting }: { arrived: boolean; waiting: boolean }) {
  if (arrived) {
    return (
      <Notice tone="good" announce>
        Thank you. The new plan applies from now on.
      </Notice>
    );
  }
  return waiting ? (
    <Notice announce>
      Thank you. We are waiting for the payment provider to confirm it. This takes a few seconds.
    </Notice>
  ) : (
    <Notice tone="warn" announce>
      The payment provider has not confirmed the purchase yet. It may take a few more minutes, and you can
      leave this page. Do not buy it again.
    </Notice>
  );
}

type Subscription = NonNullable<Billing['subscription']>;
const statuses: Record<Subscription['status'], { name: string; tone: Tone }> = {
  trialing: { name: 'Free trial', tone: 'brand' },
  active: { name: 'Active', tone: 'good' },
  past_due: { name: 'Payment is late', tone: 'warn' },
  unpaid: { name: 'Not paid', tone: 'bad' },
};

function CurrentPlan({ billing }: { billing: Billing }) {
  const { can } = useOrg();
  const { plan, subscription, billingEmail, paymentsAvailable } = billing;
  const status = subscription ? statuses[subscription.status] : null;
  const mayManage = can('billing.manage');
  return (
    <Section title="Your plan">
      <Panel className="grid gap-4">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="grid gap-1">
            <p className="flex items-center gap-2.5 text-lg font-semibold">
              {subscription?.plan.name ?? plan.name}
              {status ? <Badge tone={status.tone}>{status.name}</Badge> : null}
            </p>
            {subscription ? (
              <Terms subscription={subscription} />
            ) : (
              <p className="text-ink-soft">Free of charge.</p>
            )}
          </div>
          {mayManage && paymentsAvailable && billingEmail !== null ? <PortalButton /> : null}
        </div>
        {subscription && (subscription.status === 'past_due' || subscription.status === 'unpaid') ? (
          <Notice tone={subscription.status === 'unpaid' ? 'bad' : 'warn'}>
            {subscription.status === 'unpaid'
              ? 'The last payments failed, so the limits of the Free plan apply. Nothing was deleted. Pay the open invoice to get the plan back.'
              : 'The last payment failed. It will be tried again in the coming days, and the plan applies until then. Check the payment method.'}
          </Notice>
        ) : null}
        {mayManage && subscription?.selfService ? <Ending subscription={subscription} /> : null}
        {subscription && !subscription.selfService ? (
          <p className="text-ink-soft">This plan was arranged with us. Contact us to change it.</p>
        ) : null}
        {!mayManage ? (
          <p className="text-ink-soft">An owner of the organization can change the plan.</p>
        ) : null}
      </Panel>
    </Section>
  );
}

function Terms({ subscription }: { subscription: Subscription }) {
  const { price, seats, periodEndsAt, trialEndsAt, endsAtPeriodEnd, status } = subscription;
  const cost = price
    ? `${plural(seats, 'member')} × ${formatMoney(price.amountMinor, price.currency)} = ${formatMoney(price.amountMinor * seats, price.currency)} per ${price.interval}, before tax.`
    : null;
  const next = endsAtPeriodEnd
    ? periodEndsAt &&
      `Cancelled. It ends on ${formatMomentDay(periodEndsAt)}, and the Free plan applies after that.`
    : status === 'trialing'
      ? trialEndsAt && `Free until ${formatMomentDay(trialEndsAt)}. The first payment is on that day.`
      : status === 'active'
        ? periodEndsAt && `The next payment is on ${formatMomentDay(periodEndsAt)}.`
        : null;
  return (
    <div className="grid gap-0.5 text-ink-soft">
      {cost ? <p>{cost}</p> : null}
      {next ? <p>{next}</p> : null}
    </div>
  );
}

function PortalButton() {
  const { orgId } = useOrg();
  const open = useAction({
    run: (api) => ok(api.POST('/v1/orgs/{orgId}/billing/portal', { params: { path: { orgId } } })),
    onDone: ({ url }) => {
      window.location.assign(url);
    },
  });
  return (
    <Button
      pending={open.isPending || open.isSuccess}
      onClick={() => {
        open.mutate();
      }}
    >
      Card and billing address
    </Button>
  );
}

function Ending({ subscription }: { subscription: Subscription }) {
  const { orgId, keys } = useOrg();
  const cancelling = useOpen();
  const { plan, periodEndsAt, endsAtPeriodEnd, status } = subscription;
  const stale = [keys.billing, keys.usage];
  const path = { orgId };
  const cancel = useAction({
    run: (api) => ok(api.POST('/v1/orgs/{orgId}/billing/cancel', { params: { path } })),
    stale,
    done: 'The plan is cancelled',
    onDone: cancelling.close,
  });
  const resume = useAction({
    run: (api) => ok(api.POST('/v1/orgs/{orgId}/billing/resume', { params: { path } })),
    stale,
    done: `The ${plan.name} plan continues`,
  });
  if (endsAtPeriodEnd) {
    return (
      <div>
        <Button
          look="primary"
          pending={resume.isPending}
          onClick={() => {
            resume.mutate();
          }}
        >
          Keep the {plan.name} plan
        </Button>
      </div>
    );
  }
  const atOnce = status === 'past_due' || status === 'unpaid';
  return (
    <div>
      <Button size="sm" onClick={cancelling.show}>
        Cancel plan
      </Button>
      <Confirm
        {...cancelling}
        title={`Cancel the ${plan.name} plan?`}
        confirmLabel="Cancel plan"
        danger
        pending={cancel.isPending}
        onConfirm={() => {
          cancel.mutate();
        }}
      >
        <p>
          {atOnce || !periodEndsAt
            ? 'It ends now, because the last payment is still open.'
            : `You keep it until ${formatMomentDay(periodEndsAt)}, and there are no more payments.`}{' '}
          After that the limits of the Free plan apply. Nothing is deleted, but you cannot add more than those
          limits allow.
        </p>
      </Confirm>
    </div>
  );
}

function UsageSection() {
  const api = useApi();
  const { orgId, keys } = useOrg();
  const usage = useQuery({
    queryKey: keys.usage,
    queryFn: () => ok(api.GET('/v1/orgs/{orgId}/usage', { params: { path: { orgId } } })),
  });
  return (
    <Section
      title="Usage"
      description="Open invitations count as members. AI credits start again every month."
    >
      <Panel className="grid gap-4">
        <Loaded query={usage} skeleton={<Skeleton rows={4} className="h-6" />}>
          {({ used, limits }) => (
            <>
              <Meter label="Members" value={used.seats} max={limits.seats} format={formatNumber} />
              <Meter label="Projects" value={used.projects} max={limits.projects} format={formatNumber} />
              <Meter label="Files" value={used.storageBytes} max={limits.storageBytes} format={formatBytes} />
              <Meter
                label="AI credits"
                value={used.aiCreditsPerMonth}
                max={limits.aiCreditsPerMonth}
                format={formatNumber}
              />
            </>
          )}
        </Loaded>
      </Panel>
    </Section>
  );
}
