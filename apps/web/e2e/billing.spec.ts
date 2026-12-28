import type { Billing } from '@saas/contracts';
import type { Page } from '@playwright/test';

import { newWorkspace, register } from './api.ts';
import { expect, expectAccessible, test } from './test.ts';

type Subscription = NonNullable<Billing['subscription']>;
const pro: Subscription = {
  plan: { key: 'pro', name: 'Pro' },
  status: 'active',
  price: { interval: 'month', currency: 'usd', amountMinor: 1_200 },
  seats: 3,
  periodEndsAt: '2027-02-01T09:00:00.000Z',
  trialEndsAt: null,
  endsAtPeriodEnd: false,
  selfService: true,
};

/**
 * The tests have no payment provider, so what depends on one is put into the answers of the API here. The API itself
 * is tested against an imitation of Stripe, in apps/core.
 */
async function withSubscription(page: Page, orgId: string, change: Partial<Subscription>): Promise<void> {
  await page.unrouteAll();
  await page.route(`**/v1/orgs/${orgId}/billing`, async (route) => {
    const response = await route.fetch();
    const billing = (await response.json()) as Billing;
    const subscription = { ...pro, ...change };
    const json: Billing = {
      ...billing,
      paymentsAvailable: true,
      billingEmail: 'books@example.test',
      plan: subscription.status === 'unpaid' ? billing.plan : subscription.plan,
      subscription,
    };
    await route.fulfill({ response, json });
  });
  await page.reload();
}

test('without a payment provider the page shows use and plans, and offers nothing to buy', async ({
  open,
}) => {
  const olivia = await register('Olivia Martins');
  const { path } = await newWorkspace(olivia);
  const page = await open(olivia);
  await page.goto(`${path}/settings/billing`);
  await expect(page.getByText('Free of charge.')).toBeVisible();
  await expect(page.getByRole('meter', { name: 'Projects' })).toHaveAttribute('aria-valuetext', /1 of 3/);
  await expect(page.getByText('Plans cannot be bought here yet')).toBeVisible();
  await expect(page.getByRole('main').getByRole('button')).toHaveCount(0);
});

test('every state of a subscription says what it costs, what happens next, and what to do', async ({
  open,
}) => {
  const olivia = await register('Olivia Martins');
  const { path, orgId } = await newWorkspace(olivia);
  const page = await open(olivia);
  await page.goto(`${path}/settings/billing`);
  const plan = page.locator('section').filter({ has: page.getByRole('heading', { name: 'Your plan' }) });

  await withSubscription(page, orgId, {});
  await expect(plan).toContainText('3 members × US$12 = US$36 per month, before tax.');
  await expect(plan).toContainText('The next payment is on');
  await expect(plan.getByRole('button', { name: 'Card and billing address' })).toBeVisible();
  await plan.getByRole('button', { name: 'Cancel plan' }).click();
  await expect(page.getByRole('dialog')).toContainText('and there are no more payments');
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();

  await withSubscription(page, orgId, { status: 'trialing', trialEndsAt: '2027-01-11T09:00:00.000Z' });
  await expect(plan).toContainText('The first payment is on that day.');

  await withSubscription(page, orgId, { endsAtPeriodEnd: true });
  await expect(plan).toContainText('the Free plan applies after that');
  await expect(plan.getByRole('button', { name: 'Keep the Pro plan' })).toBeVisible();

  await withSubscription(page, orgId, { status: 'past_due' });
  await expect(plan).toContainText('The last payment failed.');
  await withSubscription(page, orgId, { status: 'unpaid' });
  await expect(plan).toContainText('Nothing was deleted.');
  await expectAccessible(page);

  await withSubscription(page, orgId, { selfService: false, price: null });
  await expect(plan).toContainText('Contact us to change it.');
  await expect(plan.getByRole('button', { name: /Cancel|Keep/ })).toHaveCount(0);
});

test('who may not see the plan does not get to it', async ({ open }) => {
  const [olivia, ann] = await Promise.all([register('Olivia Martins'), register('Ann Kowalski')]);
  const { path } = await newWorkspace(olivia, [ann]);
  const page = await open(ann);
  await page.goto(`${path}/settings/billing`);
  await expect(page.getByText('You do not have access to this.')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Plan and billing' })).toHaveCount(0);
});
