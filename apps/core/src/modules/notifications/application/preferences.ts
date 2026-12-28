import { Injectable } from '@nestjs/common';
import {
  notificationDefaults,
  notificationTypes,
  type NotificationType,
  type Preference,
  type SetPreference,
} from '@saas/contracts';
import { sql } from 'kysely';

import { CoreDb, type TenantTx } from '../../../platform/database/core-db.js';
import type { OrgAccess } from '../../../platform/http/access.js';

@Injectable()
export class Preferences {
  constructor(private readonly db: CoreDb) {}

  async list(access: OrgAccess): Promise<{ data: Preference[] }> {
    const rows = await this.db.tenant(access, (tx) =>
      tx
        .selectFrom('notification_preferences')
        .select(['type', 'in_app', 'email'])
        .where('org_id', '=', access.orgId)
        .where('user_id', '=', access.userId)
        .execute(),
    );
    const chosen = new Map(rows.map((row) => [row.type, { inApp: row.in_app, email: row.email }]));
    return {
      data: notificationTypes.map((type) => ({ type, ...(chosen.get(type) ?? notificationDefaults[type]) })),
    };
  }

  async set(access: OrgAccess, type: NotificationType, { inApp, email }: SetPreference): Promise<Preference> {
    await this.db.tenant(access, (tx) =>
      tx
        .insertInto('notification_preferences')
        .values({ org_id: access.orgId, user_id: access.userId, type, in_app: inApp, email })
        .onConflict((conflict) =>
          conflict.columns(['org_id', 'user_id', 'type']).doUpdateSet({ in_app: inApp, email }),
        )
        .execute(),
    );
    return { type, inApp, email };
  }
}

/** How each of these people wants to hear about something of this type. */
export async function readChannels(
  tx: TenantTx,
  orgId: string,
  type: NotificationType,
  userIds: readonly string[],
): Promise<(SetPreference & { userId: string })[]> {
  const rows = await tx
    .selectFrom('notification_preferences')
    .select(['user_id', 'in_app', 'email'])
    .where('org_id', '=', orgId)
    .where('type', '=', type)
    .where('user_id', '=', sql<string>`any(${userIds}::uuid[])`)
    .execute();
  const chosen = new Map(rows.map((row) => [row.user_id, { inApp: row.in_app, email: row.email }]));
  return userIds.map((userId) => ({ userId, ...(chosen.get(userId) ?? notificationDefaults[type]) }));
}
