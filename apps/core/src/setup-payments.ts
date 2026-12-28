import { parseArgs } from 'node:util';

import { setUpPayments, webhookTypes } from './modules/billing/index.js';

/**
 * Prepares a Stripe account: `pnpm setup:payments`. Amounts are for one member, in the smallest unit such as cents.
 * They count only while a price does not exist yet; after that, prices are changed at Stripe.
 */
const { values } = parseArgs({
  options: {
    currency: { type: 'string', default: 'usd' },
    'pro-month': { type: 'string', default: '1200' },
    'pro-year': { type: 'string', default: '12000' },
    live: { type: 'boolean', default: false },
  },
});
const { STRIPE_SECRET_KEY, STRIPE_API_URL } = process.env;
if (!STRIPE_SECRET_KEY) throw new Error('Set STRIPE_SECRET_KEY in .env first');
if (STRIPE_SECRET_KEY.includes('_live_') && !values.live) {
  throw new Error('This key moves real money. Add --live if you mean it');
}
const amount = (text: string): number => {
  if (!/^[1-9]\d{0,7}$/.test(text)) throw new Error(`${text} is not a whole number of cents`);
  return Number(text);
};

const { currency } = values;
await setUpPayments(
  { STRIPE_SECRET_KEY, STRIPE_API_URL: STRIPE_API_URL || undefined, WEB_URL: '' },
  [
    {
      ...{ plan: 'pro', name: 'Pro', currency },
      amounts: { month: amount(values['pro-month']), year: amount(values['pro-year']) },
    },
    // Without a price it cannot be bought online. Its subscriptions are made by hand in the Stripe dashboard.
    { plan: 'enterprise', name: 'Enterprise', currency, amounts: {} },
  ],
  (line) => process.stdout.write(`${line}\n`),
);
process.stdout.write(`\nThe webhook needs these event types:\n  ${webhookTypes.join('\n  ')}\n`);
