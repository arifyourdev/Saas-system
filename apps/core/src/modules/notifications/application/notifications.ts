import { Injectable } from '@nestjs/common';
import { maxUnreadCount, type NotificationQuery } from '@saas/contracts';
import { sql } from 'kysely';

import { CoreDb, type TenantTx } from '../../../platform/database/core-db.js';
import { AppError } from '../../../platform/errors/app-error.js';
import { appendEvent } from '../../../platform/events/event.js';
import type { OrgAccess } from '../../../platform/http/access.js';
import { readPage } from '../../../platform/http/page.js';
import { selectNotifications, toNotification } from './notification-queries.js';

/** Someone's own notifications in one organization. There is no way to ask for those of another person. */
@Injectable()
export class Notifications {
  constructor(private readonly db: CoreDb) {}

  async list(access: OrgAccess, { unread, ...page }: NotificationQuery) {
    const { rows, nextCursor } = await this.db.tenant(access, (tx) => {
      let query = selectNotifications(tx, access).where('n.in_app', '=', true);
      if (unread) query = query.where('n.read_at', 'is', null);
      // IDs are made in order of time.
      return readPage(query, page, { by: sql`n.id`, type: 'uuid', descending: true, id: sql`n.id` });
    });
    return { data: rows.map(toNotification), nextCursor };
  }

  /** Stops counting at the maximum, so it stays fast for someone who never reads any. */
  async countUnread(access: OrgAccess): Promise<{ count: number }> {
    return await this.db.tenant(access, async (tx) => {
      const some = selectNotifications(tx, access)
        .where('n.in_app', '=', true)
        .where('n.read_at', 'is', null)
        .limit(maxUnreadCount);
      return await tx
        .selectFrom(some.as('some'))
        .select(sql<number>`count(*)::int`.as('count'))
        .executeTakeFirstOrThrow();
    });
  }

  async setRead(access: OrgAccess, id: string, read: boolean): Promise<void> {
    await this.db.tenant(access, async (tx) => {
      const before = await tx
        .selectFrom('notifications')
        .select('read_at')
        .where('org_id', '=', access.orgId)
        .where('recipient_user_id', '=', access.userId)
        .where('id', '=', id)
        .where('in_app', '=', true)
        .forUpdate()
        .executeTakeFirst();
      if (!before) throw new AppError('not_found');
      if ((before.read_at !== null) === read) return;
      await tx
        .updateTable('notifications')
        .set({ read_at: read ? sql<Date>`now()` : null })
        .where('org_id', '=', access.orgId)
        .where('id', '=', id)
        .execute();
      await announce(tx, access, id);
    });
  }

  async readAll(access: OrgAccess, upTo: string): Promise<void> {
    await this.db.tenant(access, async (tx) => {
      const { numUpdatedRows } = await tx
        .updateTable('notifications')
        .set({ read_at: sql<Date>`now()` })
        .where('org_id', '=', access.orgId)
        .where('recipient_user_id', '=', access.userId)
        .where('read_at', 'is', null)
        .where('in_app', '=', true)
        .where('id', '<=', upTo)
        .executeTakeFirst();
      if (numUpdatedRows > 0n) await announce(tx, access, upTo);
    });
  }
}

/** Lets their other tabs and devices follow. */
const announce = (tx: TenantTx, { orgId, userId }: OrgAccess, id: string): Promise<void> =>
  appendEvent(tx, {
    type: 'notification.read',
    orgId,
    aggregateId: id,
    payload: { recipientUserId: userId },
  });
