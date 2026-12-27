import { z } from 'zod';

/** null means unlimited. */
const limit = z.number().int().nonnegative().nullable();

export const planSchema = z
  .object({
    key: z.string(),
    name: z.string(),
    limits: z.object({
      seats: limit,
      projects: limit,
      storageBytes: limit,
      apiRequestsPerMinute: limit,
      aiCreditsPerMonth: limit,
    }),
  })
  .meta({ id: 'Plan' });

export const planListSchema = z.object({ data: z.array(planSchema) }).meta({ id: 'PlanList' });

export type Plan = z.infer<typeof planSchema>;
export type PlanList = z.infer<typeof planListSchema>;
