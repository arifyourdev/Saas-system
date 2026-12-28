import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';

import { CoreDb } from '../../../platform/database/core-db.js';
import { appendEvent } from '../../../platform/events/event.js';
import { FileStorage } from '../../../platform/storage/file-storage.js';
import { AiService, type Source } from '../infrastructure/ai-service.js';

export const indexingDue = 'ai.indexing_due';
/** In the order in which an organization is read for the first time. */
export const sourceTypes = ['project', 'task', 'comment', 'attachment'] as const;
export type SourceType = (typeof sourceTypes)[number];
export interface Position {
  type: SourceType;
  after: string | null;
}

const pageSize = 50;
const atOnce = 5;
const maxFileBytes = 10 * 1024 * 1024;
const readableFiles = /\.(txt|md|csv|pdf|docx)$/i;

interface Found {
  source: Source;
  version: number;
  text: string;
  file: { name: string; key: string } | null;
}

/** Keeps what the assistant can search in step with projects, tasks, comments and files. */
@Injectable()
export class Indexing {
  constructor(
    private readonly db: CoreDb,
    private readonly ai: AiService,
    private readonly storage: FileStorage,
  ) {}

  /**
   * Sends the present text and then looks again. Whoever writes last also notices what changed meanwhile, so the
   * order in which events arrive does not matter.
   */
  async update(orgId: string, type: SourceType, id: string): Promise<void> {
    let sent: string | undefined;
    for (let turn = 0; turn < 5; turn++) {
      const found = await this.read(orgId, type, id);
      const now = JSON.stringify(found);
      if (now === sent) return;
      await this.send(orgId, type, id, found);
      sent = now;
    }
    throw new Error('The text keeps changing');
  }

  async forgetProject(orgId: string, projectId: string): Promise<void> {
    await this.ai.forgetProject(orgId, projectId);
  }

  /** After the assistant was turned off, nothing of the organization stays in the index. */
  async forgetIfDisabled(orgId: string): Promise<void> {
    const disabled = await this.db.tenant({ orgId, userId: null }, async (tx) => {
      const { ai_enabled: enabled } = await tx
        .selectFrom('organizations')
        .select('ai_enabled')
        .where('id', '=', orgId)
        .executeTakeFirstOrThrow();
      // Without this row it is read again from the start, if it is ever turned on again.
      if (!enabled) await tx.deleteFrom('ai_indexing').where('org_id', '=', orgId).execute();
      return !enabled;
    });
    if (disabled) await this.ai.forgetOrganization(orgId);
  }

  /** Reads one page of an organization into the index, and asks for the next one. */
  async readPage(orgId: string, { type, after }: Position): Promise<void> {
    const ids = await this.db.tenant({ orgId, userId: null }, async (tx) => {
      const from = {
        project: 'projects',
        task: 'tasks',
        comment: 'comments',
        attachment: 'attachments',
      } as const;
      const rows = await tx
        .selectFrom(from[type])
        .select('id')
        .where('org_id', '=', orgId)
        .where('deleted_at', 'is', null)
        .$if(after !== null, (query) => query.where('id', '>', after))
        .orderBy('id')
        .limit(pageSize)
        .execute();
      return rows.map((row) => row.id);
    });
    for (let start = 0; start < ids.length; start += atOnce) {
      await Promise.all(ids.slice(start, start + atOnce).map((id) => this.update(orgId, type, id)));
    }
    const nextType = sourceTypes[sourceTypes.indexOf(type) + 1];
    const next: Position | null =
      ids.length === pageSize
        ? { type, after: ids.at(-1) ?? null }
        : nextType
          ? { type: nextType, after: null }
          : null;
    await this.db.tenant({ orgId, userId: null }, async (tx) => {
      if (next) {
        await appendEvent(tx, { type: indexingDue, orgId, aggregateId: orgId, payload: { ...next } });
        return;
      }
      await tx
        .updateTable('ai_indexing')
        .set({ finished_at: sql<Date>`now()` })
        .where('org_id', '=', orgId)
        .execute();
    });
  }

  private async send(orgId: string, type: SourceType, id: string, found: Found | null): Promise<void> {
    if (!found) await this.ai.forgetSource(orgId, type, id);
    else if (found.file) {
      const content = await this.storage.read(found.file.key);
      await this.ai.indexFile(orgId, found.source, found.file.name, content);
    } else await this.ai.indexText(orgId, found.source, found.version, found.text);
  }

  /** null if it is gone, or if the organization has turned the assistant off. */
  private async read(orgId: string, type: SourceType, id: string): Promise<Found | null> {
    const row = await this.db.tenant({ orgId, userId: null }, async (tx) => {
      const { rows } = await queries[type](orgId, id).execute(tx);
      return rows[0];
    });
    if (!row) return null;
    const { projectId, parentId, title, version, text, fileName, storageKey } = row;
    return {
      source: { type, id, projectId, parentId, title },
      version,
      text: text ?? '',
      file: fileName !== null && storageKey !== null ? { name: fileName, key: storageKey } : null,
    };
  }
}

interface Row {
  projectId: string;
  parentId: string | null;
  title: string;
  version: number;
  text: string | null;
  fileName: string | null;
  storageKey: string | null;
}

const alive = (orgId: string) => sql`p.org_id = ${orgId} and p.deleted_at is null and exists (
  select 1 from core.organizations o where o.id = p.org_id and o.ai_enabled and o.deleted_at is null)`;
const taskTitle = sql`p.key || '-' || t.number || ' ' || t.title`;
const ofTask = sql`join core.tasks t on t.org_id = x.org_id and t.id = x.task_id and t.deleted_at is null
  join core.projects p on p.org_id = t.org_id and p.id = t.project_id`;

const queries = {
  project: (orgId: string, id: string) => sql<Row>`
    select p.id as "projectId", null as "parentId", p.key || ' ' || p.name as title, p.version,
      p.description as text, null as "fileName", null as "storageKey"
    from core.projects p where p.id = ${id} and ${alive(orgId)}`,
  task: (orgId: string, id: string) => sql<Row>`
    select t.project_id as "projectId", null as "parentId", ${taskTitle} as title, t.version,
      t.description as text, null as "fileName", null as "storageKey"
    from core.tasks t join core.projects p on p.org_id = t.org_id and p.id = t.project_id
    where t.id = ${id} and t.deleted_at is null and ${alive(orgId)}`,
  comment: (orgId: string, id: string) => sql<Row>`
    select t.project_id as "projectId", t.id as "parentId", 'Comment on ' || ${taskTitle} as title, x.version,
      x.body as text, null as "fileName", null as "storageKey"
    from core.comments x ${ofTask} where x.id = ${id} and x.deleted_at is null and ${alive(orgId)}`,
  // Files that are too large or of another kind can still be found through their task.
  attachment: (orgId: string, id: string) => sql<Row>`
    select t.project_id as "projectId", t.id as "parentId", x.file_name || ' in ' || ${taskTitle} as title,
      1 as version, null as text, x.file_name as "fileName", x.storage_key as "storageKey"
    from core.attachments x ${ofTask}
    where x.id = ${id} and x.deleted_at is null and x.object_purged_at is null and x.scan_status = 'clean'
      and x.size_bytes <= ${maxFileBytes} and x.file_name ~* ${readableFiles.source} and ${alive(orgId)}`,
};
