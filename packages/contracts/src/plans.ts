import { z } from 'zod';

import { priceSchema } from './billing.js';

/** null means unlimited. */
const limit = z.number().int().nonnegative().nullable();

export const limitsSchema = z.object({
  seats: limit,
  projects: limit,
  storageBytes: limit,
  apiRequestsPerMinute: limit,
  aiCreditsPerMonth: limit,
  auditRetentionDays: limit,
});
export type Limits = z.infer<typeof limitsSchema>;

export const planSchema = z
  .object({
    key: z.string(),
    name: z.string(),
    limits: limitsSchema,
    /** Empty if it cannot be bought online: Free costs nothing, others are arranged with us. */
    prices: z.array(priceSchema),
  })
  .meta({ id: 'Plan' });

export const planListSchema = z.object({ data: z.array(planSchema) }).meta({ id: 'PlanList' });

const amount = z.number().int().nonnegative();
export const usageSchema = z
  .object({
    plan: z.object({ key: z.string(), name: z.string() }),
    /** What applies to this organization: its plan, with anything negotiated on top. */
    limits: limitsSchema,
    /** Seats include invitations that are still open. AI credits are for the current month. */
    used: z.object({ seats: amount, projects: amount, storageBytes: amount, aiCreditsPerMonth: amount }),
  })
  .meta({ id: 'Usage' });
export type Usage = z.infer<typeof usageSchema>;

export type Plan = z.infer<typeof planSchema>;
export type PlanList = z.infer<typeof planListSchema>;
