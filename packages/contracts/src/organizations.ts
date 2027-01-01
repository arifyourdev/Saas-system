import { z } from 'zod';

import { text } from './text.js';

const name = text(100);
const timezone = z.string().max(60).refine(isTimezone, 'Unknown time zone');

/** What an organization can choose for itself. Reading fills in defaults, so old rows need no migration. */
export const preferencesSchema = z.object({
  timezone: timezone.default('UTC'),
  weekStartsOn: z.enum(['monday', 'sunday', 'saturday']).default('monday'),
});
export type Preferences = z.infer<typeof preferencesSchema>;

export const organizationSchema = z
  .object({
    id: z.uuid(),
    slug: z.string(),
    name: z.string(),
    preferences: preferencesSchema,
    security: z.object({ requireMfa: z.boolean(), individualAnalyticsEnabled: z.boolean() }),
    ai: z.object({
      enabled: z.boolean(),
      /** The most credits that one person may use in a month. null means no limit of their own. */
      memberCreditsPerMonth: z.number().int().nullable(),
    }),
    version: z.number().int(),
  })
  .meta({ id: 'Organization' });
export type Organization = z.infer<typeof organizationSchema>;

/** Addresses the product needs for itself, or that could pass for ours. */
const reservedSlugs =
  'about account admin api app auth billing blog docs help invitations login new register security settings signup status support www';

/** Part of web addresses, so it is short, readable and never changes. */
export const slugSchema = z
  .string()
  .regex(/^[a-z0-9][a-z0-9-]{1,46}[a-z0-9]$/, 'Use 3 to 48 lower-case letters, digits and hyphens')
  .refine((slug) => !reservedSlugs.split(' ').includes(slug), 'This address is reserved');

/** Without a slug, one is made from the name. */
export const createOrganizationSchema = z.strictObject({ name, slug: slugSchema.optional() });

export const organizationSummarySchema = z
  .object({ id: z.uuid(), slug: z.string(), name: z.string() })
  .meta({ id: 'OrganizationSummary' });
export type OrganizationSummary = z.infer<typeof organizationSummarySchema>;
export const organizationListSchema = z
  .object({ data: z.array(organizationSummarySchema), nextCursor: z.string().nullable() })
  .meta({ id: 'OrganizationList' });

export const updateOrganizationSchema = z.strictObject({
  name: name.optional(),
  preferences: z
    .strictObject({
      timezone: timezone.optional(),
      weekStartsOn: preferencesSchema.shape.weekStartsOn.unwrap().optional(),
    })
    .optional(),
});
export const updateSecuritySchema = z.strictObject({
  requireMfa: z.boolean().optional(),
  individualAnalyticsEnabled: z.boolean().optional(),
});
export const updateAiSettingsSchema = z.strictObject({
  enabled: z.boolean().optional(),
  memberCreditsPerMonth: z.number().int().min(1).max(1_000_000).nullable().optional(),
});

function isTimezone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}
