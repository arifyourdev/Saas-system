import { Injectable } from '@nestjs/common';
import type { PlanList } from '@saas/contracts';

import { CoreDb } from '../../../platform/database/core-db.js';
import { Prices } from './prices.js';

/** Public plans with their limits and prices, in display order. */
@Injectable()
export class ListPlans {
  constructor(
    private readonly db: CoreDb,
    private readonly prices: Prices,
  ) {}

  async execute(): Promise<PlanList> {
    const rows = await this.db.anonymous((tx) =>
      tx
        .selectFrom('plans')
        .innerJoin('plan_limits', 'plan_limits.plan_key', 'plans.key')
        .select(['plans.key', 'plans.name', 'plan_limits.metric', 'plan_limits.max_value'])
        .where('plans.is_public', '=', true)
        .orderBy('plans.position')
        .execute(),
    );

    const plans = Map.groupBy(rows, (row) => row.key);
    const prices = await this.prices.list([...plans.keys()]);
    return {
      data: [...plans].map(([key, limits]) => {
        const limit = (metric: string): number | null => {
          const row = limits.find((candidate) => candidate.metric === metric);
          // A missing row is a mistake in the data. Reading it as null would give the plan no limit at all.
          if (!row) throw new Error(`Plan ${key} has no limit for ${metric}`);
          return row.max_value === null ? null : Number(row.max_value);
        };
        return {
          key,
          name: limits[0]?.name ?? key,
          limits: {
            seats: limit('seats'),
            projects: limit('projects'),
            storageBytes: limit('storage_bytes'),
            apiRequestsPerMinute: limit('api_requests_per_minute'),
            aiCreditsPerMonth: limit('ai_credits_per_month'),
            auditRetentionDays: limit('audit_retention_days'),
          },
          prices: prices.filter((price) => price.plan === key),
        };
      }),
    };
  }
}
