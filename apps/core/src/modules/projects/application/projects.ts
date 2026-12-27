import { Injectable } from '@nestjs/common';
import type { CreateProject, ProjectDetail, ProjectQuery, UpdateProject } from '@saas/contracts';
import { sql, type SqlBool } from 'kysely';

import { CoreDb, type TenantTx } from '../../../platform/database/core-db.js';
import type { Json } from '../../../platform/database/schema.js';
import { AppError } from '../../../platform/errors/app-error.js';
import { explaining } from '../../../platform/errors/problem.js';
import { appendEvent } from '../../../platform/events/event.js';
import type { OrgAccess } from '../../../platform/http/access.js';
import { containing, readPage } from '../../../platform/http/page.js';
import { belongsToProject, canOpenProject, requireInProject, visibleProject } from '../../access/index.js';
import { recordAudit } from '../../audit/index.js';
import { Entitlements } from '../../entitlements/index.js';
import { prepareBoard } from '../../tasks/index.js';
import { keysFor } from '../domain/project-key.js';
import { readProject, selectProjects, toProject } from './project-queries.js';

const rules = {
  projects_org_id_key_key: ['conflict', 'Another project already uses that key'],
  projects_dates: ['rule_violated', 'The due date is before the start date'],
} as const;

@Injectable()
export class Projects {
  constructor(
    private readonly db: CoreDb,
    private readonly entitlements: Entitlements,
  ) {}

  async list(access: OrgAccess, { status, archived, mine, q, sort, ...page }: ProjectQuery) {
    const { rows, nextCursor } = await this.db.tenant(access, (tx) => {
      let query = selectProjects(tx, access.orgId)
        .where(visibleProject(access))
        .where('p.archived_at', archived ? 'is not' : 'is', null);
      if (status) query = query.where('p.status', '=', status);
      if (mine) query = query.where(belongsToProject(access));
      if (q) {
        const pattern = containing(q);
        query = query.where(sql<SqlBool>`(p.name ilike ${pattern} or p.key ilike ${pattern})`);
      }
      return readPage(
        query,
        page,
        sort === 'name'
          ? { by: sql`lower(p.name)`, type: 'text', id: sql`p.id` }
          : { by: sql`p.id`, type: 'uuid', descending: true, id: sql`p.id` },
      );
    });
    return { data: rows.map(toProject), nextCursor };
  }

  async read(access: OrgAccess, projectId: string): Promise<ProjectDetail> {
    return await this.db.tenant(access, (tx) => readProject(tx, access, projectId));
  }

  /** The creator becomes its lead and its project manager. */
  async create(access: OrgAccess, input: CreateProject): Promise<ProjectDetail> {
    const { orgId, userId } = access;
    return await explaining(rules, () =>
      this.db.tenant(access, async (tx) => {
        // New projects of one organization take turns from here, so a free key is still free when it is used.
        await this.entitlements.requireRoom(tx, orgId, 'projects');
        const key = input.key ?? (await freeKey(tx, orgId, input.name));
        const { id } = await tx
          .insertInto('projects')
          .values({
            org_id: orgId,
            key,
            name: input.name,
            description: input.description,
            visibility: input.visibility,
            status: input.status,
            start_date: input.startDate,
            due_date: input.dueDate,
            lead_user_id: userId,
            created_by: userId,
          })
          .returning('id')
          .executeTakeFirstOrThrow();
        await tx
          .insertInto('project_members')
          .columns(['org_id', 'project_id', 'user_id', 'role_id'])
          .expression((eb) =>
            eb
              .selectFrom('roles')
              .select((role) => [
                'org_id',
                role.val(id).$castTo<string>().as('project_id'),
                role.val(userId).$castTo<string>().as('user_id'),
                'id',
              ])
              .where('org_id', '=', orgId)
              .where('system_key', '=', 'project_manager'),
          )
          .execute();
        await prepareBoard(tx, orgId, id);
        await note(tx, access, id, 'project.created', { key, visibility: input.visibility });
        return await readProject(tx, access, id);
      }),
    );
  }

  async update(
    access: OrgAccess,
    projectId: string,
    version: number,
    { archived, ...input }: UpdateProject,
  ): Promise<ProjectDetail> {
    const { orgId } = access;
    return await explaining(rules, () =>
      this.db.tenant(access, async (tx) => {
        await requireInProject(tx, access, projectId, 'project.update');
        const before = await readProject(tx, access, projectId);
        const updated = await tx
          .updateTable('projects')
          .set({
            name: input.name ?? before.name,
            description: input.description ?? before.description,
            visibility: input.visibility ?? before.visibility,
            status: input.status ?? before.status,
            lead_user_id: input.leadUserId === undefined ? (before.lead?.userId ?? null) : input.leadUserId,
            start_date: input.startDate === undefined ? before.startDate : input.startDate,
            due_date: input.dueDate === undefined ? before.dueDate : input.dueDate,
            ...(archived !== undefined && {
              archived_at: archived ? sql<Date>`coalesce(archived_at, now())` : null,
            }),
          })
          .where('org_id', '=', orgId)
          .where('id', '=', projectId)
          .where('version', '=', version)
          .executeTakeFirst();
        if (updated.numUpdatedRows === 0n) throw new AppError('version_conflict');

        // The person making this change can lose sight of the project with it, so read it before checking that.
        const after = await readProject(tx, access, projectId).catch((error: unknown) => {
          if (error instanceof AppError && error.code === 'not_found') {
            throw new AppError('rule_violated', 'You would no longer see this project. Join it first');
          }
          throw error;
        });
        if (after.lead && (input.leadUserId !== undefined || after.visibility !== before.visibility)) {
          if (!(await canOpenProject(tx, orgId, after.lead.userId, projectId))) {
            throw new AppError('invalid_reference', 'The lead must be able to open the project');
          }
        }
        await note(tx, access, projectId, 'project.updated', {
          name: [before.name, after.name],
          visibility: [before.visibility, after.visibility],
          archived: [before.archivedAt !== null, after.archivedAt !== null],
        });
        return after;
      }),
    );
  }

  /** Hides it with everything in it. Nothing is erased for 30 days, and the key stays taken until then. */
  async remove(access: OrgAccess, projectId: string): Promise<void> {
    await this.db.tenant(access, async (tx) => {
      await requireInProject(tx, access, projectId, 'project.delete');
      const project = await tx
        .updateTable('projects')
        .set({ deleted_at: sql<Date>`now()` })
        .where('org_id', '=', access.orgId)
        .where('id', '=', projectId)
        .where('deleted_at', 'is', null)
        .returning(['key', 'name'])
        .executeTakeFirst();
      if (!project) throw new AppError('not_found');
      await note(tx, access, projectId, 'project.deleted', project);
    });
  }
}

async function note(
  tx: TenantTx,
  { orgId, userId }: OrgAccess,
  projectId: string,
  action: string,
  metadata: Record<string, Json>,
): Promise<void> {
  await recordAudit(tx, {
    orgId,
    actorUserId: userId,
    action,
    targetType: 'project',
    targetId: projectId,
    metadata,
  });
  await appendEvent(tx, {
    type: action,
    orgId,
    aggregateId: projectId,
    payload: { actorUserId: userId },
  });
}

/** Deleted projects keep their key, so they are counted here too. */
async function freeKey(tx: TenantTx, orgId: string, name: string): Promise<string> {
  const candidates = keysFor(name);
  for (;;) {
    const some = Array.from({ length: 50 }, () => candidates.next().value as string);
    const rows = await tx
      .selectFrom('projects')
      .select('key')
      .where('org_id', '=', orgId)
      .where('key', 'in', some)
      .execute();
    const taken = new Set(rows.map((row) => row.key));
    const free = some.find((key) => !taken.has(key));
    if (free) return free;
  }
}
