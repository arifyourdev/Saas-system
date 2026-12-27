import { createHash, type Hash } from 'node:crypto';

import { CoreDb } from '../../../platform/database/core-db.js';
import { appendEvent, type DomainEvent, type ExternalConsumer } from '../../../platform/events/event.js';
import type { FileStorage } from '../../../platform/storage/file-storage.js';
import type { MalwareScanner } from '../../../platform/storage/malware-scanner.js';
import { recordAudit } from '../../audit/index.js';
import { recordActivity } from '../../tasks/index.js';

/** Decides whether an upload may be downloaded. Can be repeated at any point. */
export class FileScan implements ExternalConsumer {
  readonly name = 'file-scan';
  readonly eventTypes = ['file.uploaded'];

  constructor(
    private readonly db: CoreDb,
    private readonly storage: FileStorage,
    private readonly scanner: MalwareScanner,
  ) {}

  async deliver({ orgId, aggregateId: id }: DomainEvent): Promise<void> {
    if (!orgId) return;
    const file = await this.db.tenant({ orgId, userId: null }, (tx) =>
      tx
        .selectFrom('attachments')
        .select(['storage_key', 'scan_status', 'deleted_at', 'object_purged_at'])
        .where('org_id', '=', orgId)
        .where('id', '=', id)
        .executeTakeFirst(),
    );
    if (!file) return;
    const key = file.storage_key;
    if (file.deleted_at || file.object_purged_at) {
      // Deleted while it waited. An attempt that stopped halfway may have published it after FileDeletion ran.
      await this.storage.delete(key);
      return;
    }
    if (file.scan_status === 'pending') {
      const upload = await this.storage.findUpload(key);
      if (!upload) return; // the hourly job marks it as failed
      const hash = createHash('sha256');
      const body = await this.storage.readUpload(key, upload.etag);
      // Closed whatever happens, or a scanner that is down would leave a connection open for each attempt.
      const found = await this.scanner.scan(hashing(body, hash)).finally(() => body.destroy());
      // The signed address still works for some minutes. If the file was replaced, this fails and all is repeated.
      if (found === null) await this.storage.acceptUpload(key, upload.etag);
      const kept = await this.decide(orgId, id, found, hash.digest());
      if (!kept) {
        await this.storage.delete(key);
        return;
      }
    }
    await this.storage.deleteUpload(key);
  }

  /** Returns whether the file stays in storage. */
  private async decide(orgId: string, id: string, found: string | null, sha256: Buffer): Promise<boolean> {
    return await this.db.tenant({ orgId, userId: null }, async (tx) => {
      const file = await tx
        .updateTable('attachments')
        .set({ scan_status: found === null ? 'clean' : 'infected', sha256 })
        .where('org_id', '=', orgId)
        .where('id', '=', id)
        .where('scan_status', '=', 'pending')
        .where('deleted_at', 'is', null)
        .where('object_purged_at', 'is', null)
        .returning(['task_id', 'uploaded_by', 'file_name'])
        .executeTakeFirst();
      if (!file) return false; // deleted during the scan
      const { task_id: taskId, uploaded_by: userId, file_name: fileName } = file;
      const { project_id: projectId } = await tx
        .selectFrom('tasks')
        .select('project_id')
        .where('org_id', '=', orgId)
        .where('id', '=', taskId)
        .executeTakeFirstOrThrow();
      await recordActivity(tx, {
        orgId,
        projectId,
        taskId,
        actorUserId: userId,
        action: found === null ? 'attachment.added' : 'attachment.rejected',
        changes: { fileName },
      });
      if (found !== null) {
        await recordAudit(tx, {
          orgId,
          actorUserId: userId,
          action: 'attachment.infected',
          targetType: 'attachment',
          targetId: id,
          metadata: { fileName, found },
        });
      }
      await appendEvent(tx, {
        type: found === null ? 'file.ready' : 'file.rejected',
        orgId,
        aggregateId: id,
        payload: { projectId, taskId, actorUserId: userId },
      });
      return true;
    });
  }
}

/** Fingerprints the bytes on their way to the scanner, so the file is read only once. */
async function* hashing(file: AsyncIterable<Uint8Array>, hash: Hash): AsyncGenerator<Uint8Array> {
  for await (const chunk of file) {
    hash.update(chunk);
    yield chunk;
  }
}
