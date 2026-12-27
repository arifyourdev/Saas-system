import { Injectable } from '@nestjs/common';
import type { Comment, PageQuery, WriteComment } from '@saas/contracts';
import { sql } from 'kysely';
import { jsonArrayFrom } from 'kysely/helpers/postgres';

import { CoreDb, type TenantTx } from '../../../platform/database/core-db.js';
import { AppError } from '../../../platform/errors/app-error.js';
import { appendEvent } from '../../../platform/events/event.js';
import type { OrgAccess } from '../../../platform/http/access.js';
import { readPage } from '../../../platform/http/page.js';
import { canOpenProject, requireInProject } from '../../access/index.js';
import { requireInTask, watch } from '../../tasks/index.js';

@Injectable()
export class Comments {
  constructor(private readonly db: CoreDb) {}

  /** The oldest first, as in a conversation. */
  async list(access: OrgAccess, taskId: string, page: PageQuery) {
    const { rows, nextCursor } = await this.db.tenant(access, async (tx) => {
      await requireInTask(tx, access, taskId, 'project.read');
      // IDs are made in order of time.
      return await readPage(selectComments(tx, access.orgId, taskId), page, {
        by: sql`c.id`,
        type: 'uuid',
        id: sql`c.id`,
      });
    });
    return { data: rows.map(toComment), nextCursor };
  }

  async create(access: OrgAccess, taskId: string, input: WriteComment): Promise<Comment> {
    const { orgId, userId } = access;
    return await this.db.tenant(access, async (tx) => {
      const { projectId } = await requireInTask(tx, access, taskId, 'comment.create');
      const mentions = await requireReaders(tx, orgId, projectId, input.mentionedUserIds);
      const { id } = await tx
        .insertInto('comments')
        .values({ org_id: orgId, task_id: taskId, author_user_id: userId, body: input.body })
        .returning('id')
        .executeTakeFirstOrThrow();
      await mention(tx, orgId, id, mentions);
      await watch(tx, orgId, taskId, [userId, ...mentions]);
      await appendEvent(tx, {
        type: 'comment.created',
        orgId,
        aggregateId: id,
        payload: { projectId, taskId, mentionedUserIds: mentions, actorUserId: userId },
      });
      return await readComment(tx, orgId, taskId, id);
    });
  }

  /** Only by its author. A moderator can remove what someone wrote, but not put words in their mouth. */
  async update(
    access: OrgAccess,
    taskId: string,
    commentId: string,
    version: number,
    input: WriteComment,
  ): Promise<Comment> {
    const { orgId, userId } = access;
    return await this.db.tenant(access, async (tx) => {
      const { projectId } = await requireInTask(tx, access, taskId, 'comment.create');
      const before = await readComment(tx, orgId, taskId, commentId);
      if (before.author.userId !== userId) throw new AppError('forbidden', 'Only its author can edit it');
      const mentions = await requireReaders(tx, orgId, projectId, input.mentionedUserIds);
      const updated = await tx
        .updateTable('comments')
        .set({ body: input.body, edited_at: sql<Date>`now()` })
        .where('org_id', '=', orgId)
        .where('id', '=', commentId)
        .where('version', '=', version)
        .executeTakeFirst();
      if (updated.numUpdatedRows === 0n) throw new AppError('version_conflict');
      await tx
        .deleteFrom('comment_mentions')
        .where('org_id', '=', orgId)
        .where('comment_id', '=', commentId)
        .execute();
      await mention(tx, orgId, commentId, mentions);
      await watch(tx, orgId, taskId, mentions);
      const already = new Set(before.mentions.map((person) => person.userId));
      await appendEvent(tx, {
        type: 'comment.updated',
        orgId,
        aggregateId: commentId,
        aggregateVersion: version + 1,
        // Only people who are new here, so an edit does not call everyone again.
        payload: {
          projectId,
          taskId,
          mentionedUserIds: mentions.filter((id) => !already.has(id)),
          actorUserId: userId,
        },
      });
      return await readComment(tx, orgId, taskId, commentId);
    });
  }

  async remove(access: OrgAccess, taskId: string, commentId: string): Promise<void> {
    const { orgId, userId } = access;
    await this.db.tenant(access, async (tx) => {
      const { projectId } = await requireInTask(tx, access, taskId, 'project.read');
      const comment = await readComment(tx, orgId, taskId, commentId);
      const own = comment.author.userId === userId;
      await requireInProject(tx, access, projectId, own ? 'comment.create' : 'comment.moderate');
      await tx
        .updateTable('comments')
        .set({ deleted_at: sql<Date>`now()` })
        .where('org_id', '=', orgId)
        .where('id', '=', commentId)
        .execute();
      await appendEvent(tx, {
        type: 'comment.deleted',
        orgId,
        aggregateId: commentId,
        payload: { projectId, taskId, actorUserId: userId },
      });
    });
  }
}

/** Naming someone who cannot open the project would tell them about it, and call them to a closed door. */
async function requireReaders(
  tx: TenantTx,
  orgId: string,
  projectId: string,
  userIds: readonly string[],
): Promise<string[]> {
  const people = [...new Set(userIds)];
  for (const userId of people) {
    if (!(await canOpenProject(tx, orgId, userId, projectId))) {
      throw new AppError('invalid_reference', 'Someone you mention cannot open this project');
    }
  }
  return people;
}

async function mention(
  tx: TenantTx,
  orgId: string,
  commentId: string,
  userIds: readonly string[],
): Promise<void> {
  if (userIds.length === 0) return;
  await tx
    .insertInto('comment_mentions')
    .values(userIds.map((userId) => ({ org_id: orgId, comment_id: commentId, user_id: userId })))
    .execute();
}

const selectComments = (tx: TenantTx, orgId: string, taskId: string) =>
  tx
    .selectFrom('comments as c')
    .innerJoin('identity.users as u', 'u.id', 'c.author_user_id')
    .select((eb) => [
      'c.id',
      'c.author_user_id',
      'u.display_name',
      'c.body',
      'c.created_at',
      'c.edited_at',
      'c.version',
      jsonArrayFrom(
        eb
          .selectFrom('comment_mentions as m')
          .innerJoin('identity.users as p', 'p.id', 'm.user_id')
          .select(['p.id as userId', 'p.display_name as displayName'])
          .whereRef('m.org_id', '=', 'c.org_id')
          .whereRef('m.comment_id', '=', 'c.id')
          .orderBy('p.id'),
      ).as('mentions'),
    ])
    .where('c.org_id', '=', orgId)
    .where('c.task_id', '=', taskId)
    .where('c.deleted_at', 'is', null);

type CommentRow = Awaited<ReturnType<ReturnType<typeof selectComments>['executeTakeFirstOrThrow']>>;
const toComment = (row: CommentRow): Comment => ({
  id: row.id,
  author: { userId: row.author_user_id, displayName: row.display_name },
  body: row.body,
  mentions: row.mentions,
  createdAt: row.created_at.toISOString(),
  editedAt: row.edited_at?.toISOString() ?? null,
  version: row.version,
});

async function readComment(tx: TenantTx, orgId: string, taskId: string, commentId: string): Promise<Comment> {
  const row = await selectComments(tx, orgId, taskId).where('c.id', '=', commentId).executeTakeFirst();
  if (!row) throw new AppError('not_found');
  return toComment(row);
}
