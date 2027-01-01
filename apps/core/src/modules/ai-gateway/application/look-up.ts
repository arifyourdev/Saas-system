import { Injectable } from '@nestjs/common';
import { taskPriorities, type AiSource } from '@saas/contracts';
import { sql, type SqlBool } from 'kysely';

import { CoreDb, type TenantTx } from '../../../platform/database/core-db.js';
import { AppError } from '../../../platform/errors/app-error.js';
import type { RunAccess } from '../../../platform/http/access.js';
import { containing } from '../../../platform/http/page.js';
import { readVisibleProjectIds, requireInProject, visibleProject } from '../../access/index.js';
import { taskKeyPattern } from '../domain/suggestion.js';
import type { KnowledgeSource, ListProjects, SearchTasks } from '../domain/tool-input.js';
import { compact } from './facts.js';
import { findProject } from './suggestions.js';

const maxProjects = 50;
const maxPeople = 100;
const maxComments = 20;
const longText = 6_000;
const shortText = 1_500;

/** What the assistant can read. Everything is limited to what the person it works for can open right now. */
@Injectable()
export class LookUp {
  constructor(private readonly db: CoreDb) {}

  async listProjects({ access, projectId }: RunAccess, { words }: ListProjects) {
    return await this.db.tenant(access, async (tx) => {
      const rows = await tx
        .selectFrom('projects as p')
        .leftJoin('identity.users as l', 'l.id', 'p.lead_user_id')
        .select(['p.key', 'p.name', 'p.status', 'l.display_name as lead'])
        .select([day('p.start_date').as('startDate'), day('p.due_date').as('dueDate')])
        .select(
          sql<number>`(select count(*)::int from core.tasks t where t.org_id = p.org_id
          and t.project_id = p.id and t.deleted_at is null and t.completed_at is null)`.as('openTasks'),
        )
        .where('p.org_id', '=', access.orgId)
        .where('p.deleted_at', 'is', null)
        .where('p.archived_at', 'is', null)
        .where(visibleProject(access))
        .$if(projectId !== null, (query) => query.where('p.id', '=', projectId))
        .$if(Boolean(words), (query) => {
          const pattern = containing(words ?? '');
          return query.where(sql<SqlBool>`(p.name ilike ${pattern} or p.key ilike ${pattern})`);
        })
        .orderBy(sql`lower(p.name)`)
        .orderBy('p.id')
        .limit(maxProjects + 1)
        .execute();
      return { projects: rows.slice(0, maxProjects).map(compact), more: rows.length > maxProjects };
    });
  }

  async getProject(run: RunAccess, key: string) {
    const { access } = run;
    const { orgId } = access;
    return await this.db.tenant(access, async (tx) => {
      const { id } = await findProject(tx, run, key);
      const permissions = await requireInProject(tx, access, id, 'project.read');
      const project = await tx
        .selectFrom('projects as p')
        .leftJoin('identity.users as l', 'l.id', 'p.lead_user_id')
        .select(['p.key', 'p.name', 'p.status', 'l.display_name as lead', 'p.description'])
        .select([day('p.start_date').as('startDate'), day('p.due_date').as('dueDate')])
        .select(sql<boolean>`p.archived_at is not null`.as('archived'))
        .where('p.org_id', '=', orgId)
        .where('p.id', '=', id)
        .executeTakeFirstOrThrow();
      const statuses = await tx
        .selectFrom('workflow_statuses as s')
        .select(['s.name', 's.category'])
        .select(
          sql<number>`(select count(*)::int from core.tasks t where t.org_id = s.org_id
          and t.project_id = s.project_id and t.status_id = s.id and t.deleted_at is null)`.as('tasks'),
        )
        .where('s.org_id', '=', orgId)
        .where('s.project_id', '=', id)
        .orderBy('s.position')
        .execute();
      const milestones = await tx
        .selectFrom('milestones as m')
        .select(['m.id', 'm.name', day('m.due_date').as('dueDate')])
        .select(sql<boolean>`m.completed_at is not null`.as('completed'))
        .select(
          sql<number>`(select count(*)::int from core.tasks t where t.org_id = m.org_id
          and t.project_id = m.project_id and t.milestone_id = m.id and t.deleted_at is null
          and t.completed_at is null)`.as('openTasks'),
        )
        .where('m.org_id', '=', orgId)
        .where('m.project_id', '=', id)
        .orderBy(sql`m.due_date nulls last`)
        .orderBy('m.id')
        .limit(50)
        .execute();
      const { rows: people } = await sql<{ id: string; name: string; openTasks: number }>`
        select u.id, u.display_name as name, (select count(*)::int from core.tasks t where t.org_id = ${orgId}
          and t.project_id = ${id} and t.assignee_user_id = u.id and t.deleted_at is null
          and t.completed_at is null) as "openTasks"
        from (
          select pm.user_id from core.project_members pm where pm.org_id = ${orgId} and pm.project_id = ${id}
          union
          select tm.user_id from core.project_teams pt
          join core.team_members tm on tm.org_id = pt.org_id and tm.team_id = pt.team_id
          where pt.org_id = ${orgId} and pt.project_id = ${id}
        ) belongs
        join core.organization_members om on om.org_id = ${orgId} and om.user_id = belongs.user_id
          and om.status = 'active'
        join identity.users u on u.id = belongs.user_id
        order by lower(u.display_name), u.id limit ${maxPeople}`.execute(tx);
      return {
        project: compact({ ...project, description: cut(project.description, longText) }),
        statuses,
        milestones: milestones.map(compact),
        people,
        // The model plans better when it knows what will be refused. The check itself is made each time.
        youMay: {
          createTasks: permissions.has('task.create') && !project.archived,
          changeTasks: permissions.has('task.update') && !project.archived,
          assignTasks: permissions.has('task.assign') && !project.archived,
          createMilestones: permissions.has('milestone.manage') && !project.archived,
        },
      };
    });
  }

  async searchTasks(run: RunAccess, input: SearchTasks) {
    const { access } = run;
    const { orgId } = access;
    const read = async (tx: TenantTx) => {
      const projectIds = await scopeOf(tx, run, input.project);
      const visible = await readVisibleProjectIds(tx, access);
      const limit = input.limit ?? 20;
      const state = input.state ?? 'open';
      const conditions = [sql`true`];
      if (state !== 'any') conditions.push(sql`(t.completed_at is null) = ${state === 'open'}`);
      if (input.assignee) {
        const who = await findPerson(tx, run, input.assignee);
        conditions.push(who === null ? sql`t.assignee_user_id is null` : sql`t.assignee_user_id = ${who}`);
      }
      if (input.priority) conditions.push(sql`t.priority = ${taskPriorities.indexOf(input.priority)}`);
      if (input.dueFrom) conditions.push(sql`t.due_date >= ${input.dueFrom}::date`);
      if (input.dueTo) conditions.push(sql`t.due_date <= ${input.dueTo}::date`);
      if (typeof input.blocked === 'boolean') {
        conditions.push(sql`(${openBlockers(visible)} > 0) = ${input.blocked}`);
      }

      let ids: string[] | null = null;
      if (input.words) {
        const { rows } = await sql<{ task_id: string }>`
          select task_id from app.search_task_ids(${input.words}, ${projectIds}::uuid[], 200)`.execute(tx);
        ids = rows.map((row) => row.task_id);
        conditions.push(sql`t.id = any(${ids}::uuid[])`);
      }
      const { rows } = await sql<TaskLine & { total: number }>`
        select ${taskLine(visible)}, count(*) over ()::int as total
        from ${taskTables}
        where t.org_id = ${orgId} and t.project_id = any(${projectIds}::uuid[]) and t.deleted_at is null
          and ${sql.join(conditions, sql` and `)}
        order by ${ids ? sql`array_position(${ids}::uuid[], t.id)` : sql`t.due_date nulls last, t.priority desc`}, t.id
        limit ${limit}`.execute(tx);
      return {
        tasks: rows.map(toLine),
        // So that "how many" has an answer without reading them all.
        found: rows[0]?.total ?? 0,
      };
    };
    return await this.db.tenant(access, read, { heavy: true });
  }

  async getTask(run: RunAccess, key: string) {
    const { access } = run;
    const { orgId } = access;
    return await this.db.tenant(access, async (tx) => {
      const [, projectKey = '', number] = taskKeyPattern.exec(key) ?? [];
      const project = await findProject(tx, run, projectKey);
      const visible = await readVisibleProjectIds(tx, access);
      const { rows } = await sql<TaskLine & { id: string; description: string; createdOn: string }>`
        select ${taskLine(visible)}, t.id, t.description, t.created_at::date::text as "createdOn"
        from ${taskTables}
        where t.org_id = ${orgId} and t.project_id = ${project.id} and t.number = ${Number(number)}
          and t.deleted_at is null`.execute(tx);
      const [row] = rows;
      if (!row) throw new AppError('not_found', `There is no task ${key}`);
      const { id, description, createdOn } = row;
      const others = async (condition: ReturnType<typeof sql>) => {
        const { rows: found } = await sql<TaskLine>`
          select ${taskLine(visible)} from ${taskTables}
          where t.org_id = ${orgId} and t.project_id = any(${visible}::uuid[]) and t.deleted_at is null
            and ${condition}
          order by t.id limit 50`.execute(tx);
        return found.map(({ key: other, title, status, assignee }) =>
          compact({ key: other, title, status, assignee }),
        );
      };
      const link = (from: string, to: string) => sql`t.id in (select ${sql.ref(`d.${to}`)}
        from core.task_dependencies d where d.org_id = ${orgId} and ${sql.ref(`d.${from}`)} = ${id})`;
      const comments = await tx
        .selectFrom('comments as c')
        .innerJoin('identity.users as u', 'u.id', 'c.author_user_id')
        .select(['u.display_name as author', 'c.body', sql<string>`c.created_at::date::text`.as('on')])
        .where('c.org_id', '=', orgId)
        .where('c.task_id', '=', id)
        .where('c.deleted_at', 'is', null)
        .orderBy('c.id', 'desc')
        .limit(maxComments)
        .execute();
      const files = await tx
        .selectFrom('attachments')
        .select('file_name')
        .where('org_id', '=', orgId)
        .where('task_id', '=', id)
        .where('scan_status', '=', 'clean')
        .where('deleted_at', 'is', null)
        .orderBy('id')
        .limit(20)
        .execute();
      return {
        ...toLine(row),
        createdOn,
        description: cut(description, longText),
        subtasks: await others(sql`t.parent_id = ${id}`),
        waitsFor: await others(link('blocked_task_id', 'blocker_task_id')),
        holdsUp: await others(link('blocker_task_id', 'blocked_task_id')),
        latestComments: comments.reverse().map(({ body, ...comment }) => ({
          ...comment,
          text: cut(body, shortText),
        })),
        files: files.map((file) => file.file_name),
      };
    });
  }

  /** Where a search for knowledge may look. Applied before anything is ranked. */
  async knowledgeScope(
    run: RunAccess,
    project: string | null | undefined,
  ): Promise<{ projectIds: string[] }> {
    return await this.db.tenant(run.access, async (tx) => ({
      projectIds: await scopeOf(tx, run, project),
    }));
  }

  /**
   * Which of these found texts may be shown, with their present titles. The search index is a little behind: a task
   * can be deleted, or a project made private, between a search and the last update of the index.
   */
  async knowledgeSources(
    run: RunAccess,
    sources: readonly KnowledgeSource[],
  ): Promise<{ sources: Omit<AiSource, 'quote'>[] }> {
    const { orgId } = run.access;
    return await this.db.tenant(run.access, async (tx) => {
      const projectIds = await scopeOf(tx, run, null);
      const ids = (type: KnowledgeSource['type']) =>
        sources.filter((source) => source.type === type).map(({ id }) => id);
      const inTask = (from: ReturnType<typeof sql>, type: string, title: ReturnType<typeof sql>) => sql`
        select ${type} as type, x.id, t.project_id as "projectId", t.id as "taskId", ${title} as title
        from ${from} join core.tasks t on t.org_id = x.org_id and t.id = x.task_id and t.deleted_at is null
        join core.projects p on p.org_id = t.org_id and p.id = t.project_id
        where x.org_id = ${orgId} and x.deleted_at is null and t.project_id = any(${projectIds}::uuid[])`;
      const label = sql`p.key || '-' || t.number || ' ' || t.title`;
      const { rows } = await sql<Omit<AiSource, 'quote'>>`
        select 'project' as type, p.id, p.id as "projectId", null::uuid as "taskId", p.key || ' ' || p.name as title
        from core.projects p
        where p.org_id = ${orgId} and p.id = any(${ids('project')}::uuid[]) and p.id = any(${projectIds}::uuid[])
        union all
        select 'task', t.id, t.project_id, t.id, ${label}
        from core.tasks t join core.projects p on p.org_id = t.org_id and p.id = t.project_id
        where t.org_id = ${orgId} and t.id = any(${ids('task')}::uuid[]) and t.deleted_at is null
          and t.project_id = any(${projectIds}::uuid[])
        union all
        ${inTask(sql`core.comments x`, 'comment', sql`'Comment on ' || ${label}`)}
          and x.id = any(${ids('comment')}::uuid[])
        union all
        ${inTask(sql`core.attachments x`, 'attachment', sql`x.file_name || ' in ' || ${label}`)}
          and x.id = any(${ids('attachment')}::uuid[]) and x.scan_status = 'clean'`.execute(tx);
      return { sources: rows };
    });
  }
}

const day = (column: string) => sql<string | null>`${sql.ref(column)}::text`;
const cut = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, max)} [${text.length - max} more characters]`;

interface TaskLine {
  key: string;
  title: string;
  status: string;
  priority: number;
  assignee: string | null;
  milestone: string | null;
  parent: string | null;
  estimate: string | null;
  startDate: string | null;
  dueDate: string | null;
  completedOn: string | null;
  openBlockers: number;
}
const taskTables = sql`core.tasks t
  join core.projects p on p.org_id = t.org_id and p.id = t.project_id
  join core.workflow_statuses s on s.org_id = t.org_id and s.id = t.status_id
  left join identity.users a on a.id = t.assignee_user_id
  left join core.milestones m on m.org_id = t.org_id and m.id = t.milestone_id
  left join core.tasks parent on parent.org_id = t.org_id and parent.id = t.parent_id`;
/** Only what the person can open counts, as everywhere else. */
const openBlockers = (visible: readonly string[]) => sql`(select count(*)::int from core.task_dependencies d
  join core.tasks b on b.org_id = d.org_id and b.id = d.blocker_task_id
  where d.org_id = t.org_id and d.blocked_task_id = t.id and b.completed_at is null and b.deleted_at is null
    and b.project_id = any(${visible}::uuid[]))`;
const taskLine = (
  visible: readonly string[],
) => sql`p.key || '-' || t.number as key, t.title, s.name as status, t.priority,
  a.display_name as assignee, m.name as milestone, p.key || '-' || parent.number as parent, t.estimate,
  t.start_date::text as "startDate", t.due_date::text as "dueDate", t.completed_at::date::text as "completedOn",
  ${openBlockers(visible)} as "openBlockers"`;
const toLine = (row: TaskLine) => {
  const { key, title, status, assignee, milestone, parent, startDate, dueDate, completedOn } = row;
  const { priority, estimate, openBlockers: blockers } = row;
  return compact({
    ...{ key, title, status, assignee, milestone, parent, startDate, dueDate, completedOn },
    priority: taskPriorities[priority] ?? 'none',
    estimate: estimate === null ? null : Number(estimate),
    openBlockers: blockers || null,
  });
};

/** The projects that a run may read: one if it is about one, or all that the person sees. */
async function scopeOf(tx: TenantTx, run: RunAccess, key: string | null | undefined): Promise<string[]> {
  if (key) return [(await findProject(tx, run, key)).id];
  const visible = await readVisibleProjectIds(tx, run.access);
  return run.projectId === null ? visible : visible.filter((id) => id === run.projectId);
}

/** Returns null for tasks that nobody has. */
async function findPerson(tx: TenantTx, { access }: RunAccess, who: string): Promise<string | null> {
  if (who === 'none') return null;
  if (who === 'me') return access.userId;
  const rows = await tx
    .selectFrom('organization_members as m')
    .innerJoin('identity.users as u', 'u.id', 'm.user_id')
    .select(['u.id', 'u.display_name as name'])
    .where('m.org_id', '=', access.orgId)
    .where(sql<SqlBool>`(u.id::text = ${who.toLowerCase()} or u.display_name ilike ${containing(who)})`)
    .orderBy('u.id')
    .limit(10)
    .execute();
  const exact = rows.filter(({ name }) => name.toLowerCase() === who.toLowerCase());
  const [found, ...rest] = exact.length > 0 ? exact : rows;
  if (!found) throw new AppError('invalid_reference', `Nobody here is called "${who}"`);
  if (rest.length > 0) {
    const names = [found, ...rest].map(({ id, name }) => `${name} (${id})`).join(', ');
    throw new AppError('invalid_reference', `Several people match. Use an ID: ${names}`);
  }
  return found.id;
}
