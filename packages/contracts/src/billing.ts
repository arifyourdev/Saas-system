import { z } from 'zod';

import { pageQuerySchema } from './pagination.js';

export const billingIntervalSchema = z.enum(['month', 'year']);
export type BillingInterval = z.infer<typeof billingIntervalSchema>;

/** Money is a whole number of the smallest unit, such as cents. Not every currency has 100 of them. */
const money = z.number().int();
const currency = z.string().regex(/^[a-z]{3}$/);

/** What one member costs for one interval, before tax. */
export const priceSchema = z
  .object({ interval: billingIntervalSchema, currency, amountMinor: money.nonnegative() })
  .meta({ id: 'Price' });
export type Price = z.infer<typeof priceSchema>;

const plan = z.object({ key: z.string(), name: z.string() });
export const subscriptionSchema = z
  .object({
    plan,
    /** With `past_due` the plan still applies while the payment is tried again. With `unpaid` it does not. */
    status: z.enum(['trialing', 'active', 'past_due', 'unpaid']),
    /** null if the plan was arranged by hand and has no price of this kind. */
    price: priceSchema.nullable(),
    /** Members that are paid for. */
    seats: z.number().int().positive(),
    periodEndsAt: z.iso.datetime().nullable(),
    trialEndsAt: z.iso.datetime().nullable(),
    /** Cancelled, and runs until periodEndsAt. */
    endsAtPeriodEnd: z.boolean(),
    /** False for a plan that was arranged by hand. It can only be changed by contacting us. */
    selfService: z.boolean(),
  })
  .meta({ id: 'Subscription' });
export type Subscription = z.infer<typeof subscriptionSchema>;

export const billingSchema = z
  .object({
    /** What applies now. */
    plan,
    /** null on the Free plan. */
    subscription: subscriptionSchema.nullable(),
    /** Free days that a first purchase starts with. 0 after the first one. */
    trialDays: z.number().int().nonnegative(),
    /** Where the payment provider sends receipts. null before the first purchase. */
    billingEmail: z.string().nullable(),
    /** False while this installation has no payment provider. Nothing can be bought then. */
    paymentsAvailable: z.boolean(),
  })
  .meta({ id: 'Billing' });
export type Billing = z.infer<typeof billingSchema>;

export const choosePlanSchema = z.strictObject({
  plan: z.string().regex(/^[a-z][a-z_]{0,49}$/),
  interval: billingIntervalSchema,
});
export type ChoosePlan = z.infer<typeof choosePlanSchema>;

/** A page of the payment provider. Send the browser there. */
export const checkoutSchema = z
  .object({ url: z.url(), expiresAt: z.iso.datetime() })
  .meta({ id: 'Checkout' });
export type Checkout = z.infer<typeof checkoutSchema>;
export const portalSchema = z.object({ url: z.url() }).meta({ id: 'BillingPortal' });

/** What a change of plan would cost now. Moves by a few cents while time passes. */
export const planPreviewSchema = z
  .object({
    currency,
    /** Charged at once. */
    dueNowMinor: money.nonnegative(),
    /** Left over from what was already paid, and used for the next invoices. */
    creditMinor: money.nonnegative(),
  })
  .meta({ id: 'PlanPreview' });
export type PlanPreview = z.infer<typeof planPreviewSchema>;

const invoiceStatus = z.enum(['open', 'paid', 'void', 'uncollectible']);
export const invoiceSchema = z
  .object({
    id: z.uuid(),
    /** As printed on it. */
    number: z.string().nullable(),
    status: invoiceStatus,
    currency,
    subtotalMinor: money,
    taxMinor: money,
    /** Below zero when a change of plan left a credit. */
    totalMinor: money,
    amountPaidMinor: money,
    issuedAt: z.iso.datetime(),
    dueAt: z.iso.datetime().nullable(),
    paidAt: z.iso.datetime().nullable(),
  })
  .meta({ id: 'Invoice' });
export type Invoice = z.infer<typeof invoiceSchema>;
export const invoiceListSchema = z
  .object({ data: z.array(invoiceSchema), nextCursor: z.string().nullable() })
  .meta({ id: 'InvoiceList' });
export const invoiceQuerySchema = pageQuerySchema.extend({ status: invoiceStatus.optional() });
export type InvoiceQuery = z.infer<typeof invoiceQuerySchema>;

/** Anyone who has one of these addresses can open the invoice, so do not store them. */
export const invoiceLinksSchema = z
  .object({
    pdfUrl: z.url().nullable(),
    /** Where it can be seen, and paid if it is still open. */
    pageUrl: z.url().nullable(),
  })
  .meta({ id: 'InvoiceLinks' });
export type InvoiceLinks = z.infer<typeof invoiceLinksSchema>;

const paymentStatus = z.enum([
  'pending',
  'succeeded',
  'failed',
  'refunded',
  'partially_refunded',
  /** The card holder asked their bank for the money back. */
  'disputed',
]);
export const paymentSchema = z
  .object({
    id: z.uuid(),
    invoiceId: z.uuid().nullable(),
    status: paymentStatus,
    currency,
    amountMinor: money.nonnegative(),
    refundedMinor: money.nonnegative(),
    /** The provider's code, such as `card_declined`. */
    failureCode: z.string().nullable(),
    /** null for other ways to pay. */
    card: z.object({ brand: z.string(), last4: z.string() }).nullable(),
    at: z.iso.datetime(),
  })
  .meta({ id: 'Payment' });
export type Payment = z.infer<typeof paymentSchema>;
export const paymentListSchema = z
  .object({ data: z.array(paymentSchema), nextCursor: z.string().nullable() })
  .meta({ id: 'PaymentList' });
export const paymentQuerySchema = pageQuerySchema.extend({ status: paymentStatus.optional() });
export type PaymentQuery = z.infer<typeof paymentQuerySchema>;
