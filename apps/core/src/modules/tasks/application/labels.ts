import { Injectable } from '@nestjs/common';
import type { Label, PageQuery, SetLabel } from '@saas/contracts';
import { sql } from 'kysely';

import { CoreDb, type TenantTx } from '../../../platform/database/core-db.js';
import { AppError } from '../../../platform/errors/app-error.js';
import { explaining } from '../../../platform/errors/problem.js';
import { appendEvent } from '../../../platform/events/event.js';
import type { OrgAccess } from '../../../platform/http/access.js';
import { readPage } from '../../../platform/http/page.js';

const rules = { labels_name_key: ['conflict', 'There is already a label with that name'] } as const;

/** Shared by all projects, so that a search for "bug" means the same everywhere. */
@Injectable()
export class Labels {
  constructor(private readonly db: CoreDb) {}

  async list(access: OrgAccess, page: PageQuery) {
    const { rows, nextCursor } = await this.db.tenant(access, (tx) => {
      const query = tx
        .selectFrom('labels')
        .select(['id', 'name', 'color'])
        .where('org_id', '=', access.orgId);
      return readPage(query, page, { by: sql`lower(name)`, type: 'text', id: sql`id` });
    });
    return { data: rows, nextCursor };
  }

  async create(access: OrgAccess, input: SetLabel): Promise<Label> {
    return await explaining(rules, () =>
      this.db.tenant(access, async (tx) => {
        const label = await tx
          .insertInto('labels')
          .values({ org_id: access.orgId, ...input })
          .returning(['id', 'name', 'color'])
          .executeTakeFirstOrThrow();
        await announce(tx, access, label.id);
        return label;
      }),
    );
  }

  /** Replaces both, so sending it twice changes nothing more. */
  async set(access: OrgAccess, labelId: string, input: SetLabel): Promise<Label> {
    return await explaining(rules, () =>
      this.db.tenant(access, async (tx) => {
        const label = await tx
          .updateTable('labels')
          .set(input)
          .where('org_id', '=', access.orgId)
          .where('id', '=', labelId)
          .returning(['id', 'name', 'color'])
          .executeTakeFirst();
        if (!label) throw new AppError('not_found');
        await announce(tx, access, labelId);
        return label;
      }),
    );
  }

  /** Also takes it off every task. */
  async remove(access: OrgAccess, labelId: string): Promise<void> {
    await this.db.tenant(access, async (tx) => {
      const { numDeletedRows } = await tx
        .deleteFrom('labels')
        .where('org_id', '=', access.orgId)
        .where('id', '=', labelId)
        .executeTakeFirst();
      if (numDeletedRows === 0n) throw new AppError('not_found');
      await announce(tx, access, labelId);
    });
  }
}

const announce = (tx: TenantTx, { orgId, userId }: OrgAccess, labelId: string): Promise<void> =>
  appendEvent(tx, {
    type: 'labels.changed',
    orgId,
    aggregateId: labelId,
    payload: { actorUserId: userId },
  });
