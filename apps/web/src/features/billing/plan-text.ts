import type { BillingInterval, Limits, Plan, Price } from '@saas/contracts';

import { formatBytes, formatMoney, formatNumber, plural } from '@/lib/format';

const count = (value: number | null, one: string, many = `${one}s`): string =>
  value === null ? `Unlimited ${many}` : plural(value, one, many);

/** The same words on the public price list and in the settings. */
export function describeLimits(limits: Limits): string[] {
  const { seats, projects, storageBytes, aiCreditsPerMonth, auditRetentionDays } = limits;
  return [
    count(seats, 'member'),
    count(projects, 'project'),
    storageBytes === null ? 'Unlimited storage' : `${formatBytes(storageBytes)} for files`,
    aiCreditsPerMonth === null
      ? 'Unlimited AI credits'
      : `${formatNumber(aiCreditsPerMonth)} AI credits a month`,
    auditRetentionDays === null
      ? 'Audit log kept without end'
      : `Audit log for ${duration(auditRetentionDays)}`,
  ];
}

const duration = (days: number): string =>
  days >= 365 && days % 365 === 0 ? plural(days / 365, 'year') : plural(days, 'day');

export const priceFor = ({ prices }: Plan, interval: BillingInterval): Price | undefined =>
  prices.find((price) => price.interval === interval);

export const intervalNames: Record<BillingInterval, string> = { month: 'Monthly', year: 'Yearly' };

export const describePrice = ({ amountMinor, currency, interval }: Price): string =>
  `${formatMoney(amountMinor, currency)} per member and ${interval}`;

/** How much less a year costs than twelve months, in percent. Null if it is not less. */
export function yearlySaving(plan: Plan): number | null {
  const [month, year] = [priceFor(plan, 'month'), priceFor(plan, 'year')];
  if (!month || !year || month.currency !== year.currency || month.amountMinor === 0) return null;
  const saving = Math.floor((1 - year.amountMinor / (month.amountMinor * 12)) * 100);
  return saving > 0 ? saving : null;
}
