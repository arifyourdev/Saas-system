import { sql } from 'kysely';
import { z } from 'zod';

import { CoreDb } from '../../../platform/database/core-db.js';
import type { DomainEvent, ExternalConsumer } from '../../../platform/events/event.js';
import type { FileStorage } from '../../../platform/storage/file-storage.js';

const due = z.object({ unfinished: z.boolean().default(false) });

/** Deletes files from storage: at once when a person removes one, and hourly what nothing needs any more. */
export class FileDeletion implements ExternalConsumer {
  readonly name = 'file-deletion';
  readonly eventTypes = ['file.deleted', 'file.rejected', 'file.deletion_due'];

  constructor(
    private readonly db: CoreDb,
    private readonly storage: FileStorage,
  ) {}

  async deliver({ orgId, aggregateId: id, payload }: DomainEvent): Promise<void> {
    if (!orgId) return;
    const scope = { orgId, userId: null };
    const file = await this.db.tenant(scope, (tx) =>
      tx
        .selectFrom('attachments')
        .select(['storage_key', 'scan_status', 'object_purged_at'])
        .where('org_id', '=', orgId)
        .where('id', '=', id)
        .executeTakeFirst(),
    );
    if (!file || file.object_purged_at) return;
    // Its scan was late, not lost.
    if (due.parse(payload).unfinished && file.scan_status === 'clean') return;
    await this.storage.delete(file.storage_key);
    await this.db.tenant(scope, (tx) =>
      tx
        .updateTable('attachments')
        .set({
          // Written only now: until then the row says that there is still a file to delete.
          object_purged_at: sql<Date>`now()`,
          scan_status: sql<string>`case scan_status when 'pending' then 'failed' else scan_status end`,
        })
        .where('org_id', '=', orgId)
        .where('id', '=', id)
        .execute(),
    );
  }
}
