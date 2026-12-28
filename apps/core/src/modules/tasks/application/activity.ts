import type { PageQuery, TaskActivity } from '@saas/contracts';
import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';
import { z } from 'zod';

import { CoreDb, type TenantTx } from '../../../platform/database/core-db.js';
import type { Json } from '../../../platform/database/schema.js';
import type { OrgAccess } from '../../../platform/http/access.js';
import { readPage } from '../../../platform/http/page.js';
import { requireInTask } from './task-queries.js';

export interface Activity {
  orgId: string;
  projectId: string;
  taskId: string;
  /** null when the system did it. */
  actorUserId: string | null;
  /** ai when that person accepted what the assistant suggested. */
  by?: 'user' | 'ai';
  /** `<thing>.<past tense>`, such as `task.updated`. */
  action: string;
  /** Before and after, by field. People by ID, so that deleting an account removes their name here too. */
  changes?: Record<string, Json>;
}

/** What happened to a task, for the people working on it. The audit log is separate and about security. */
export async function recordActivity(tx: TenantTx, ...entries: Activity[]): Promise<void> {
  if (entries.length === 0) return;
  await tx
    .insertInto('task_activity')
    .values(
      entries.map((entry) => ({
        org_id: entry.orgId,
        project_id: entry.projectId,
        task_id: entry.taskId,
        actor_user_id: entry.actorUserId,
        actor_type: entry.actorUserId === null ? 'system' : (entry.by ?? 'user'),
        action: entry.action,
        changes: JSON.stringify(entry.changes ?? {}),
      })),
    )
    .execute();
}

@Injectable()
export class TaskHistory {
  constructor(private readonly db: CoreDb) {}

  async list(access: OrgAccess, taskId: string, page: PageQuery) {
    const { rows, nextCursor } = await this.db.tenant(access, async (tx) => {
      await requireInTask(tx, access, taskId, 'project.read');
      const query = tx
        .selectFrom('task_activity as h')
        .leftJoin('identity.users as u', 'u.id', 'h.actor_user_id')
        .select(['h.id', 'h.occurred_at', 'h.actor_user_id', 'u.display_name', 'h.actor_type', 'h.action'])
        .select('h.changes')
        .where('h.org_id', '=', access.orgId)
        .where('h.task_id', '=', taskId);
      return await readPage(query, page, {
        by: sql`h.occurred_at`,
        type: 'timestamptz',
        descending: true,
        id: sql`h.id`,
      });
    });
    return {
      data: rows.map((row): TaskActivity => ({
        id: row.id,
        at: row.occurred_at.toISOString(),
        actor: row.actor_user_id ? { userId: row.actor_user_id, displayName: row.display_name ?? '' } : null,
        actorType: row.actor_type as TaskActivity['actorType'],
        action: row.action,
        changes: z.record(z.string(), z.json()).parse(row.changes),
      })),
      nextCursor,
    };
  }
}
