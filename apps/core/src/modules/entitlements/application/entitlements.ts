import { Injectable } from '@nestjs/common';
import type { Limits, Usage } from '@saas/contracts';
import { sql } from 'kysely';

import { Cache } from '../../../platform/cache/cache.js';
import { CoreDb, type TenantTx } from '../../../platform/database/core-db.js';
import { AppError } from '../../../platform/errors/app-error.js';
import type { OrgAccess } from '../../../platform/http/access.js';
import type { OrgQuota } from '../../../platform/http/quota.js';

const cacheSeconds = 60;
const metrics = {
  seats: 'seats',
  projects: 'projects',
  storage_bytes: 'storageBytes',
  api_requests_per_minute: 'apiRequestsPerMinute',
  ai_credits_per_month: 'aiCreditsPerMonth',
  audit_retention_days: 'auditRetentionDays',
} as const satisfies Record<string, keyof Limits>;

/** Counted from the rows themselves, so the number cannot drift from reality. */
const counted = {
  seats: sql<string>`(
    (select count(*) from core.organization_members where org_id = app.current_org_id() and status = 'active') +
    (select count(*) from core.invitations where org_id = app.current_org_id()
       and accepted_at is null and revoked_at is null and expires_at > now()))`,
  projects: sql<string>`(
    select count(*) from core.projects where org_id = app.current_org_id() and deleted_at is null)`,
  // Until a file is gone from storage, including uploads that were announced and have not arrived.
  storage_bytes: sql<string>`(
    select coalesce(sum(size_bytes), 0) from core.attachments
    where org_id = app.current_org_id() and object_purged_at is null)`,
};
const nouns: Record<keyof typeof counted, string> = {
  seats: 'seats',
  projects: 'projects',
  storage_bytes: 'bytes of files',
};

/** What an organization may use, and how much of it is used. */
@Injectable()
export class Entitlements implements OrgQuota {
  constructor(
    private readonly db: CoreDb,
    private readonly cache: Cache,
  ) {}

  /**
   * Makes sure there is room for more seats, projects or files. Call it in the transaction that adds them. Requests
   * for the same limit take turns until that transaction ends, so two at once cannot both take the last place.
   * An organization already over its limit, after a downgrade, keeps everything but cannot add more.
   */
  async requireRoom(tx: TenantTx, orgId: string, metric: keyof typeof counted, adding = 1): Promise<void> {
    await sql`select pg_advisory_xact_lock(hashtextextended(${`limit:${metric}:${orgId}`}, 0))`.execute(tx);
    const { used, max, planKey } = await readRoom(tx, orgId, metric);
    if (max !== null && used + adding > max) {
      throw new AppError(
        'limit_reached',
        `The ${planKey} plan of this organization allows ${max} ${nouns[metric]}`,
      );
    }
  }

  async usage(access: OrgAccess): Promise<Usage> {
    return await this.db.tenant(access, async (tx) => {
      const { limits, planKey } = await readLimits(tx, access.orgId);
      const plan = await tx
        .selectFrom('plans')
        .select(['key', 'name'])
        .where('key', '=', planKey)
        .executeTakeFirstOrThrow();
      const { rows } = await sql<{ seats: string; projects: string; bytes: string }>`
        select ${counted.seats} as seats, ${counted.projects} as projects, ${counted.storage_bytes} as bytes`.execute(
        tx,
      );
      const credits = await selectCredits(tx, access.orgId).executeTakeFirst();
      return {
        plan,
        limits,
        used: {
          seats: Number(rows[0]?.seats),
          projects: Number(rows[0]?.projects),
          storageBytes: Number(rows[0]?.bytes),
          aiCreditsPerMonth: Number(credits?.used ?? 0),
        },
      };
    });
  }

  /** Asked for on every request, so it is cached for a minute. */
  async requestsPerMinute(orgId: string): Promise<number | null> {
    const cached = await this.cache.get(cacheKey(orgId));
    if (cached !== null) return cached === unlimited ? null : Number(cached);
    const { limits } = await this.db.tenant({ orgId, userId: null }, (tx) => readLimits(tx, orgId));
    const max = limits.apiRequestsPerMinute;
    await this.cache.set(cacheKey(orgId), max === null ? unlimited : String(max), cacheSeconds);
    return max;
  }
}

/** How much of one limit is used now. Not counted if there is no limit, which is max null. */
export async function readRoom(
  tx: TenantTx,
  orgId: string,
  metric: keyof typeof counted,
): Promise<{ used: number; max: number | null; planKey: string }> {
  const { limits, planKey } = await readLimits(tx, orgId);
  const max = limits[metrics[metric]];
  if (max === null) return { used: 0, max, planKey };
  const { rows } = await sql<{ used: string }>`select ${counted[metric]} as used`.execute(tx);
  return { used: Number(rows[0]?.used), max, planKey };
}

/**
 * The AI credits of this month: those used, and those set aside for runs that go on. Locks the counter if there is
 * one, so that what is decided from the answer is still true when it is written.
 */
export async function readRoomForCredits(
  tx: TenantTx,
  orgId: string,
): Promise<{ used: number; reserved: number; max: number | null; planKey: string }> {
  const row = await selectCredits(tx, orgId).forUpdate().executeTakeFirst();
  const { limits, planKey } = await readLimits(tx, orgId);
  const [used, reserved] = [Number(row?.used ?? 0), Number(row?.reserved ?? 0)];
  return { used, reserved, max: limits.aiCreditsPerMonth, planKey };
}

const selectCredits = (tx: TenantTx, orgId: string) =>
  tx
    .selectFrom('usage_counters')
    .select(['used', 'reserved'])
    .where('org_id', '=', orgId)
    .where('metric', '=', 'ai_credits_per_month')
    .where('period_start', '=', sql<Date>`date_trunc('month', now() at time zone 'UTC')::date`);

const unlimited = 'unlimited';
const cacheKey = (orgId: string): string => `org:${orgId}:requests-per-minute`;

async function readLimits(tx: TenantTx, orgId: string): Promise<{ planKey: string; limits: Limits }> {
  const { rows } = await sql<{ plan_key: string; metric: string; max_value: string | null }>`
    select plan_key, metric, max_value from app.effective_limits(${orgId})`.execute(tx);
  const entries = Object.entries(metrics).map(([metric, name]) => {
    const row = rows.find((candidate) => candidate.metric === metric);
    // Reading a missing row as null would remove the limit.
    if (!row) throw new Error(`No limit defined for ${metric}`);
    return [name, row.max_value === null ? null : Number(row.max_value)];
  });
  return { planKey: rows[0]?.plan_key ?? 'free', limits: Object.fromEntries(entries) as Limits };
}
