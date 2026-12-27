import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import type { Attachment, CreateAttachment, Download, PageQuery, Upload } from '@saas/contracts';
import { sql } from 'kysely';

import { CoreDb, type TenantTx } from '../../../platform/database/core-db.js';
import { AppError } from '../../../platform/errors/app-error.js';
import { appendEvent } from '../../../platform/events/event.js';
import type { OrgAccess } from '../../../platform/http/access.js';
import { readPage } from '../../../platform/http/page.js';
import { FileStorage } from '../../../platform/storage/file-storage.js';
import { requireInProject } from '../../access/index.js';
import { Entitlements } from '../../entitlements/index.js';
import { recordActivity, requireInTask } from '../../tasks/index.js';

/**
 * Files never pass through this API. It signs an address for one file of one size, and the browser sends the
 * file to the storage. The worker scans it, and only then can anyone download it.
 */
@Injectable()
export class Attachments {
  constructor(
    private readonly db: CoreDb,
    private readonly storage: FileStorage,
    private readonly entitlements: Entitlements,
  ) {}

  /** The newest first. */
  async list(access: OrgAccess, taskId: string, page: PageQuery) {
    const { rows, nextCursor } = await this.db.tenant(access, async (tx) => {
      await requireInTask(tx, access, taskId, 'project.read');
      return await readPage(selectAttachments(tx, access.orgId, taskId), page, {
        by: sql`f.created_at`,
        type: 'timestamptz',
        descending: true,
        id: sql`f.id`,
      });
    });
    return { data: rows.map(toAttachment), nextCursor };
  }

  /** The announced size counts towards the plan at once, so many uploads together cannot pass the limit. */
  async create(access: OrgAccess, taskId: string, input: CreateAttachment): Promise<Upload> {
    const { orgId, userId } = access;
    const id = randomUUID();
    const key = `org/${orgId}/${id}`;
    const { url, fields, expiresAt } = await this.storage.signUpload(key, input.sizeBytes);
    const attachment = await this.db.tenant(access, async (tx) => {
      await requireInTask(tx, access, taskId, 'attachment.create');
      await this.entitlements.requireRoom(tx, orgId, 'storage_bytes', input.sizeBytes);
      await tx
        .insertInto('attachments')
        .values({
          org_id: orgId,
          id,
          task_id: taskId,
          uploaded_by: userId,
          file_name: input.fileName,
          content_type: input.contentType,
          size_bytes: input.sizeBytes,
          storage_key: key,
        })
        .execute();
      return toAttachment(await readAttachment(tx, orgId, taskId, id));
    });
    return { attachment, upload: { url, fields, expiresAt: expiresAt.toISOString() } };
  }

  /** Says that the upload is finished, which starts the scan. Saying it twice does no harm. */
  async complete(access: OrgAccess, taskId: string, attachmentId: string): Promise<Attachment> {
    const { orgId, userId } = access;
    const find = async (tx: TenantTx) => {
      const { projectId } = await requireInTask(tx, access, taskId, 'attachment.create');
      const row = await readAttachment(tx, orgId, taskId, attachmentId);
      if (row.uploaded_by !== userId) throw new AppError('forbidden', 'Only its uploader can do this');
      return { projectId, row };
    };
    const { row } = await this.db.tenant(access, find);
    if (row.scan_status !== 'pending') return toAttachment(row);
    // Between the two transactions, because nothing should be locked while another system answers.
    if (!(await this.storage.findUpload(row.storage_key))) {
      throw new AppError('rule_violated', 'The file has not arrived. Upload it first');
    }
    return await this.db.tenant(access, async (tx) => {
      const { projectId, row: current } = await find(tx);
      await appendEvent(tx, {
        type: 'file.uploaded',
        orgId,
        aggregateId: attachmentId,
        payload: { projectId, taskId, actorUserId: userId },
      });
      return toAttachment(current);
    });
  }

  async download(access: OrgAccess, taskId: string, attachmentId: string): Promise<Download> {
    const row = await this.db.tenant(access, async (tx) => {
      await requireInTask(tx, access, taskId, 'project.read');
      return await readAttachment(tx, access.orgId, taskId, attachmentId);
    });
    if (row.scan_status !== 'clean' || row.object_purged_at) {
      throw new AppError(
        'rule_violated',
        row.scan_status === 'pending' ? 'This file is still being checked' : 'This file was not accepted',
      );
    }
    const { url, expiresAt } = await this.storage.signDownload(row.storage_key, row.file_name);
    return { url, expiresAt: expiresAt.toISOString() };
  }

  /** The worker deletes the file itself moments later. */
  async remove(access: OrgAccess, taskId: string, attachmentId: string): Promise<void> {
    const { orgId, userId } = access;
    await this.db.tenant(access, async (tx) => {
      const { projectId } = await requireInTask(tx, access, taskId, 'project.read');
      const row = await readAttachment(tx, orgId, taskId, attachmentId);
      const own = row.uploaded_by === userId;
      await requireInProject(tx, access, projectId, own ? 'attachment.create' : 'comment.moderate');
      await tx
        .updateTable('attachments')
        .set({ deleted_at: sql<Date>`now()` })
        .where('org_id', '=', orgId)
        .where('id', '=', attachmentId)
        .execute();
      await recordActivity(tx, {
        orgId,
        projectId,
        taskId,
        actorUserId: userId,
        action: 'attachment.removed',
        changes: { fileName: row.file_name },
      });
      await appendEvent(tx, {
        type: 'file.deleted',
        orgId,
        aggregateId: attachmentId,
        payload: { projectId, taskId, actorUserId: userId },
      });
    });
  }
}

const selectAttachments = (tx: TenantTx, orgId: string, taskId: string) =>
  tx
    .selectFrom('attachments as f')
    .innerJoin('identity.users as u', 'u.id', 'f.uploaded_by')
    .select([
      'f.id',
      'f.file_name',
      'f.content_type',
      'f.size_bytes',
      'f.scan_status',
      'f.storage_key',
      'f.object_purged_at',
      'f.uploaded_by',
      'u.display_name',
      'f.created_at',
    ])
    .where('f.org_id', '=', orgId)
    .where('f.task_id', '=', taskId)
    .where('f.deleted_at', 'is', null);

type AttachmentRow = Awaited<ReturnType<ReturnType<typeof selectAttachments>['executeTakeFirstOrThrow']>>;
const toAttachment = (row: AttachmentRow): Attachment => ({
  id: row.id,
  fileName: row.file_name,
  contentType: row.content_type,
  sizeBytes: Number(row.size_bytes),
  scanStatus: row.scan_status as Attachment['scanStatus'],
  uploadedBy: { userId: row.uploaded_by, displayName: row.display_name },
  createdAt: row.created_at.toISOString(),
});

async function readAttachment(
  tx: TenantTx,
  orgId: string,
  taskId: string,
  attachmentId: string,
): Promise<AttachmentRow> {
  const row = await selectAttachments(tx, orgId, taskId).where('f.id', '=', attachmentId).executeTakeFirst();
  if (!row) throw new AppError('not_found');
  return row;
}
