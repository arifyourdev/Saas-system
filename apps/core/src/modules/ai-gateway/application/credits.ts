import type { AiFeature } from '@saas/contracts';
import { sql } from 'kysely';

import type { TenantTx } from '../../../platform/database/core-db.js';
import { AppError } from '../../../platform/errors/app-error.js';
import { readRoomForCredits } from '../../entitlements/index.js';
import { chargedFor, creditsFor, features, microsPerCredit } from '../domain/features.js';

const metric = 'ai_credits_per_month';
/** How many requests one person can have open. Those that wait for a decision do not count. */
const maxOpen = 3;

/** What a request cost so far. For one that still waits for a decision, that is what it used until then. */
export const spent = sql<number>`coalesce(
  used_credits, least(reserved_credits, ceil(cost_micros / ${sql.lit(microsPerCredit)}::numeric)))`;

/** What was used this month, to show it. What is only set aside is left out, because most of it comes back. */
export async function readSpent(
  tx: TenantTx,
  orgId: string,
  userId: string,
): Promise<{ used: number; usedByYou: number; limit: number | null }> {
  const { used, max } = await readRoomForCredits(tx, orgId);
  const { open, own } = await tx
    .selectFrom('ai_requests')
    .select([
      sql<number>`coalesce(sum(${spent}) filter (where finished_at is null), 0)::int`.as('open'),
      sql<number>`coalesce(sum(${spent}) filter (where user_id = ${userId}), 0)::int`.as('own'),
    ])
    .where('org_id', '=', orgId)
    .where('month', '=', thisMonth)
    .executeTakeFirstOrThrow();
  return { used: used + open, usedByYou: own, limit: max };
}

/** What one person used this month, with what is reserved for them. */
async function readUsedBy(tx: TenantTx, orgId: string, userId: string): Promise<number> {
  const row = await tx
    .selectFrom('ai_requests')
    .select(sql<number>`coalesce(sum(coalesce(used_credits, reserved_credits)), 0)::int`.as('n'))
    .where('org_id', '=', orgId)
    .where('user_id', '=', userId)
    .where('month', '=', thisMonth)
    .executeTakeFirstOrThrow();
  return row.n;
}

export const thisMonth = sql<Date>`date_trunc('month', now() at time zone 'UTC')::date`;

/**
 * Sets credits aside for one run: as many as it may use at most, or what is left if that is less. So nobody can
 * spend the same credits twice, and a run can never cost more than the organization has.
 */
export async function reserve(
  tx: TenantTx,
  { orgId, userId, feature }: { orgId: string; userId: string; feature: AiFeature },
  memberLimit: number | null,
): Promise<number> {
  await tx
    .insertInto('usage_counters')
    .values({ org_id: orgId, metric, period_start: thisMonth })
    .onConflict((conflict) => conflict.doNothing())
    .execute();
  // Locks the counter, so that requests of one organization take turns from here.
  const { used, reserved, max, planKey } = await readRoomForCredits(tx, orgId);

  const { n: open } = await tx
    .selectFrom('ai_requests')
    .select(sql<number>`count(*)::int`.as('n'))
    .where('org_id', '=', orgId)
    .where('user_id', '=', userId)
    .where('status', 'in', ['queued', 'running'])
    .executeTakeFirstOrThrow();
  if (open >= maxOpen) {
    throw new AppError('rate_limited', 'Wait until one of your other requests is finished', undefined, 10);
  }

  const { min, max: most } = features[feature].credits;
  const left = max === null ? most : max - used - reserved;
  if (left < min && left + reserved >= min) {
    const detail =
      'The last AI credits are set aside for requests that still run. Try again when they are done';
    throw new AppError('rate_limited', detail, undefined, 10);
  }
  if (left < min) {
    throw new AppError(
      'limit_reached',
      `The ${planKey} plan of this organization allows ${max} AI credits a month, and not enough are left`,
    );
  }
  const own = memberLimit === null ? most : memberLimit - (await readUsedBy(tx, orgId, userId));
  if (own < min) {
    throw new AppError(
      'limit_reached',
      `You used the ${memberLimit} AI credits that each person has a month`,
    );
  }
  const credits = Math.min(most, left, own);
  await tx
    .updateTable('usage_counters')
    .set((eb) => ({ reserved: eb('reserved', '+', String(credits)) }))
    .where('org_id', '=', orgId)
    .where('metric', '=', metric)
    .where('period_start', '=', thisMonth)
    .execute();
  return credits;
}

interface Held {
  month: string;
  reserved_credits: number;
}

/**
 * While suggestions wait for a person, which can take days, a run keeps only what it used. Otherwise one of them could
 * lock all others out.
 */
export async function release(tx: TenantTx, orgId: string, run: Held, costMicros: number): Promise<number> {
  const kept = Math.min(run.reserved_credits, Math.max(creditsFor(costMicros), 1));
  await hold(tx, orgId, run.month, kept - run.reserved_credits);
  return kept;
}

/**
 * For a run that goes on after a decision. Gives it as many credits as at the start, or what is left. `enough` tells
 * whether going on makes sense. Can be repeated.
 */
export async function extend(
  tx: TenantTx,
  orgId: string,
  run: Held & { user_id: string; feature: AiFeature; cost_micros: string; isThisMonth: boolean },
  memberLimit: number | null,
): Promise<{ credits: number; enough: boolean }> {
  const { min, max: most } = features[run.feature].credits;
  const { used, reserved, max } = await readRoomForCredits(tx, orgId);
  const left = max === null ? most : max - used - reserved;
  const own = memberLimit === null ? most : memberLimit - (await readUsedBy(tx, orgId, run.user_id));
  const wanted = most - run.reserved_credits;
  // What a run costs belongs to the month in which it began, and that one is over.
  const more = run.isThisMonth ? Math.max(Math.min(wanted, left, own), 0) : 0;
  await hold(tx, orgId, run.month, more);
  const credits = run.reserved_credits + more;
  return { credits, enough: credits - creditsFor(Number(run.cost_micros)) >= min };
}

async function hold(tx: TenantTx, orgId: string, month: string, credits: number): Promise<void> {
  if (credits === 0) return;
  await tx
    .updateTable('usage_counters')
    .set((eb) => ({ reserved: eb('reserved', '+', String(credits)) }))
    .where('org_id', '=', orgId)
    .where('metric', '=', metric)
    .where('period_start', '=', sql<Date>`${month}::date`)
    .execute();
}

/** Gives back what was not used. Returns the credits that count, never more than were set aside. */
export async function settle(
  tx: TenantTx,
  orgId: string,
  run: Held,
  costMicros: number,
  errorCode: string | null,
): Promise<number> {
  const used = Math.min(chargedFor(costMicros, errorCode), run.reserved_credits);
  await tx
    .updateTable('usage_counters')
    .set((eb) => ({
      used: eb('used', '+', String(used)),
      reserved: eb('reserved', '-', String(run.reserved_credits)),
    }))
    .where('org_id', '=', orgId)
    .where('metric', '=', metric)
    .where('period_start', '=', sql<Date>`${run.month}::date`)
    .execute();
  return used;
}
