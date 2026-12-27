import { z } from 'zod';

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
    ai: z.object({ enabled: z.boolean() }),
    version: z.number().int(),
  })
  .meta({ id: 'Organization' });
export type Organization = z.infer<typeof organizationSchema>;

export const updateOrganizationSchema = z.strictObject({
  name: z.string().trim().min(1).max(100).optional(),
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
export const updateAiSettingsSchema = z.strictObject({ enabled: z.boolean() });

function isTimezone(value: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone: value });
    return true;
  } catch {
    return false;
  }
}
