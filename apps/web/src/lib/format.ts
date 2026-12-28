/** One language and one style for every date and number, the same on the server and in the browser. */
const locale = 'en-GB';

const dayFormat = new Intl.DateTimeFormat(locale, { day: 'numeric', month: 'short', timeZone: 'UTC' });
const dayWithYearFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' });
const momentFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeStyle: 'short' });
const momentDayFormat = new Intl.DateTimeFormat(locale, { dateStyle: 'medium' });
const longDayFormat = new Intl.DateTimeFormat(locale, { weekday: 'long', day: 'numeric', month: 'long' });
const relativeFormat = new Intl.RelativeTimeFormat(locale, { numeric: 'auto' });
const numberFormat = new Intl.NumberFormat(locale);

/** A calendar day such as 2031-03-11. It has no time zone, so it must not get one here either. */
export function formatDay(day: string, now = new Date()): string {
  const date = new Date(`${day}T00:00:00Z`);
  return (date.getUTCFullYear() === now.getFullYear() ? dayFormat : dayWithYearFormat).format(date);
}

/** A moment, in the time zone of the person who looks at it. */
export const formatMoment = (at: string): string => momentFormat.format(new Date(at));
export const formatMomentDay = (at: string): string => momentDayFormat.format(new Date(at));

/** "Monday 28 December", for the day itself. */
export const formatLongDay = (now: Date): string => longDayFormat.format(now);

const steps: [Intl.RelativeTimeFormatUnit, number][] = [
  ['minute', 60],
  ['hour', 60 * 60],
  ['day', 24 * 60 * 60],
];
/** "5 minutes ago". Becomes a date after a week, when counting days no longer helps. */
export function formatAgo(at: string, now = new Date()): string {
  const seconds = (new Date(at).getTime() - now.getTime()) / 1000;
  const size = Math.abs(seconds);
  if (size < 45) return 'just now';
  if (size > 7 * 24 * 60 * 60) return formatMomentDay(at);
  const [unit, length] = steps.findLast(([, length]) => size >= length * 0.75) ?? (['minute', 60] as const);
  return relativeFormat.format(Math.round(seconds / length), unit);
}

/** The date of today where this person is, as it is written in the API. */
export function today(now = new Date()): string {
  const [year, month, day] = [now.getFullYear(), now.getMonth() + 1, now.getDate()];
  return `${year}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

export const formatNumber = (value: number): string => numberFormat.format(value);

const byteUnits = ['B', 'KB', 'MB', 'GB', 'TB'];
export function formatBytes(bytes: number): string {
  const step = Math.min(Math.floor(Math.log(Math.max(bytes, 1)) / Math.log(1024)), byteUnits.length - 1);
  const value = bytes / 1024 ** step;
  return `${numberFormat.format(Number(value.toFixed(value < 10 && step > 0 ? 1 : 0)))} ${byteUnits[step] ?? ''}`;
}

/** The amount is in the smallest unit of the currency, and not every currency has a hundred of them. */
export function formatMoney(amountMinor: number, currency: string): string {
  const digits =
    new Intl.NumberFormat(locale, { style: 'currency', currency }).resolvedOptions().maximumFractionDigits ??
    2;
  const amount = amountMinor / 10 ** digits;
  return new Intl.NumberFormat(locale, {
    style: 'currency',
    currency,
    minimumFractionDigits: Number.isInteger(amount) ? 0 : digits,
  }).format(amount);
}

export const plural = (count: number, one: string, many = `${one}s`): string =>
  `${formatNumber(count)} ${count === 1 ? one : many}`;

/** `in_progress` to "In progress". */
export function toWords(name: string): string {
  const words = name.replaceAll(/[._]/g, ' ');
  return words.charAt(0).toUpperCase() + words.slice(1);
}
