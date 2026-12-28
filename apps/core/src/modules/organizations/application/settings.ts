import { Injectable } from '@nestjs/common';
import { preferencesSchema, type Organization, type Preferences } from '@saas/contracts';

import { CoreDb, type TenantTx } from '../../../platform/database/core-db.js';
import { AppError } from '../../../platform/errors/app-error.js';
import { appendEvent } from '../../../platform/events/event.js';
import type { OrgAccess, Principal } from '../../../platform/http/access.js';
import { CachedOrgAccess } from '../../access/index.js';
import { recordAudit } from '../../audit/index.js';

/** Only the settings that change. */
export interface SettingsChange {
  name?: string | undefined;
  preferences?: { [K in keyof Preferences]?: Preferences[K] | undefined } | undefined;
  requireMfa?: boolean | undefined;
  individualAnalyticsEnabled?: boolean | undefined;
  aiEnabled?: boolean | undefined;
  aiMemberCreditsPerMonth?: number | null | undefined;
}

@Injectable()
export class Settings {
  constructor(
    private readonly db: CoreDb,
    private readonly orgAccess: CachedOrgAccess,
  ) {}

  async read(access: OrgAccess): Promise<Organization> {
    return await this.db.tenant(access, (tx) => readOrganization(tx, access.orgId));
  }

  async update(
    access: OrgAccess,
    principal: Principal,
    version: number,
    change: SettingsChange,
  ): Promise<Organization> {
    if (change.requireMfa && !principal.mfa) {
      throw new AppError(
        'rule_violated',
        'Turn on two-step sign-in for yourself first, or you would be locked out',
      );
    }
    const after = await this.db.tenant(access, async (tx) => {
      const before = await readOrganization(tx, access.orgId);
      const preferences = { ...before.preferences, ...defined(change.preferences ?? {}) };
      const updated = await tx
        .updateTable('organizations')
        .set({
          name: change.name ?? before.name,
          settings: JSON.stringify(preferences),
          require_mfa: change.requireMfa ?? before.security.requireMfa,
          individual_analytics_enabled:
            change.individualAnalyticsEnabled ?? before.security.individualAnalyticsEnabled,
          ai_enabled: change.aiEnabled ?? before.ai.enabled,
          ai_member_credits_per_month:
            change.aiMemberCreditsPerMonth === undefined
              ? before.ai.memberCreditsPerMonth
              : change.aiMemberCreditsPerMonth,
        })
        .where('id', '=', access.orgId)
        .where('version', '=', version)
        .executeTakeFirst();
      if (updated.numUpdatedRows === 0n) throw new AppError('version_conflict');
      const saved = await readOrganization(tx, access.orgId);
      const metadata = difference(before, saved);
      if (Object.keys(metadata).length === 0) return saved;
      await recordAudit(tx, {
        orgId: access.orgId,
        actorUserId: access.userId,
        action: 'organization.updated',
        targetType: 'organization',
        targetId: access.orgId,
        metadata,
      });
      await appendEvent(tx, {
        type: 'organization.updated',
        orgId: access.orgId,
        aggregateId: access.orgId,
        aggregateVersion: saved.version,
        payload: { changed: Object.keys(metadata) },
      });
      return saved;
    });
    // Whether two-step sign-in is required is cached with everyone's permissions.
    if (change.requireMfa !== undefined) await this.orgAccess.changed(access.orgId);
    return after;
  }
}

export async function readOrganization(tx: TenantTx, orgId: string): Promise<Organization> {
  const row = await tx
    .selectFrom('organizations')
    .selectAll()
    .where('id', '=', orgId)
    .executeTakeFirstOrThrow();
  return {
    id: row.id,
    slug: row.slug,
    name: row.name,
    preferences: preferencesSchema.parse(row.settings),
    security: { requireMfa: row.require_mfa, individualAnalyticsEnabled: row.individual_analytics_enabled },
    ai: { enabled: row.ai_enabled, memberCreditsPerMonth: row.ai_member_credits_per_month },
    version: row.version,
  };
}

const defined = <T extends object>(value: T): Partial<T> =>
  Object.fromEntries(Object.entries(value).filter(([, entry]) => entry !== undefined)) as Partial<T>;

/** Old and new value of every setting that changed, such as `security.requireMfa`. */
function difference(before: Organization, after: Organization): Record<string, [string, string]> {
  const flat = ({ name, preferences, security, ai }: Organization): Record<string, string> => ({
    name,
    ...prefixed('preferences', preferences),
    ...prefixed('security', security),
    ...prefixed('ai', ai),
  });
  const [old, now] = [flat(before), flat(after)];
  return Object.fromEntries(
    Object.keys(now)
      .filter((key) => old[key] !== now[key])
      .map((key) => [key, [old[key] ?? '', now[key] ?? '']]),
  );
}

const prefixed = (prefix: string, values: object): Record<string, string> =>
  Object.fromEntries(Object.entries(values).map(([key, value]) => [`${prefix}.${key}`, String(value)]));
