import { Injectable } from '@nestjs/common';
import { taskPriorities } from '@saas/contracts';
import { sql, type RawBuilder } from 'kysely';

import { CoreDb, type TenantTx } from '../../../platform/database/core-db.js';
import { AppError } from '../../../platform/errors/app-error.js';
import type { RunAccess } from '../../../platform/http/access.js';
import { readVisibleProjectIds, requireInProject } from '../../access/index.js';
import { forecast } from '../domain/forecast.js';
import { readToday } from './today.js';

const maxOpen = 150;
const maxOwn = 60;
const maxDone = 60;
const weeksOfPace = 8;
/** Without a change for this long, work that was begun has probably stopped. */
const idleDays = 14;

interface OpenTask {
  key: string;
  title: string;
  status: string;
  started: boolean;
  priority: number;
  assignee: string | null;
  milestone: string | null;
  estimate: string | null;
  startDate: string | null;
  dueDate: string | null;
  daysLate: number;
  daysUnchanged: number;
  blockedBy: string[] | null;
  holdsUp: number;
}

/**
 * Figures for reports and advice, counted by the database. The model puts them into words and does no sums. There is
 * nothing here about how much one person gets done, only the open work that everyone sees on the board.
 */
@Injectable()
export class Facts {
  constructor(private readonly db: CoreDb) {}

  async ofProject({ access, projectId }: RunAccess, days: number) {
    if (projectId === null) throw new AppError('invalid_reference', 'This request is not about a project');
    const { orgId } = access;
    const read = async (tx: TenantTx) => {
      await requireInProject(tx, access, projectId, 'project.read');
      const visible = await readVisibleProjectIds(tx, access);
      const { date: today } = await readToday(tx, orgId);
      const tasks = sql`core.tasks t
        join core.workflow_statuses s on s.org_id = t.org_id and s.id = t.status_id
        where t.org_id = ${orgId} and t.project_id = ${projectId} and t.deleted_at is null`;
      const from = sql`(${today}::date - ${days}::int)`;

      const project = await one(tx, projectRow(orgId, projectId));
      const counts = await one(
        tx,
        sql<Record<string, number>>`
        select count(*) filter (where t.completed_at is null)::int as open,
          count(*) filter (where s.category = 'done')::int as done,
          count(*) filter (where s.category = 'cancelled')::int as cancelled,
          count(*) filter (where t.completed_at is null and s.category = 'in_progress')::int as "inProgress",
          count(*) filter (where t.completed_at is null and t.due_date < ${today}::date)::int as overdue,
          count(*) filter (where t.completed_at is null
            and t.due_date between ${today}::date and ${today}::date + 14)::int as "dueInTwoWeeks",
          count(*) filter (where t.completed_at is null and t.assignee_user_id is null)::int as "withoutAssignee",
          count(*) filter (where t.completed_at is null and t.due_date is null)::int as "withoutDueDate",
          count(*) filter (where t.completed_at is null and s.category = 'in_progress'
            and t.updated_at < ${today}::date - ${idleDays}::int)::int as "startedButUnchangedForTwoWeeks"
        from ${tasks}`,
      );
      const period = await one(
        tx,
        sql<Record<string, number>>`
        select count(*) filter (where t.created_at >= ${from})::int as created,
          count(*) filter (where s.category = 'done' and t.completed_at >= ${from})::int as done,
          count(*) filter (where t.created_at < ${from})::int as "createdInPeriodBefore",
          count(*) filter (where s.category = 'done' and t.completed_at < ${from})::int as "doneInPeriodBefore"
        from ${tasks}
          and greatest(t.created_at, t.completed_at) >= ${today}::date - 2 * ${days}::int
          and (t.created_at >= ${today}::date - 2 * ${days}::int or t.completed_at >= ${today}::date - 2 * ${days}::int)`,
      );
      const pace = await all(
        tx,
        sql<{ n: number }>`
        select (select count(*)::int from ${tasks} and s.category = 'done'
          and t.completed_at >= ${today}::date + 1 - (w + 1) * 7 and t.completed_at < ${today}::date + 1 - w * 7) as n
        from generate_series(${weeksOfPace - 1}::int, 0, -1) as w`,
      );
      const milestones = await all(
        tx,
        sql<{ name: string; dueDate: string | null; completed: boolean; open: number; closed: number }>`
        select m.name, m.due_date::text as "dueDate", m.completed_at is not null as completed,
          count(t.id) filter (where t.completed_at is null)::int as open,
          count(t.completed_at)::int as closed
        from core.milestones m
        left join core.tasks t on t.org_id = m.org_id and t.project_id = m.project_id and t.milestone_id = m.id
          and t.deleted_at is null
        where m.org_id = ${orgId} and m.project_id = ${projectId}
        group by m.org_id, m.id order by m.due_date nulls last, m.id limit 30`,
      );
      const people = await all(
        tx,
        sql<{ id: string; name: string; open: number; overdue: number; estimate: string | null }>`
        select u.id, u.display_name as name, count(*)::int as open,
          count(*) filter (where t.due_date < ${today}::date)::int as overdue, sum(t.estimate) as estimate
        from core.tasks t join identity.users u on u.id = t.assignee_user_id
        where t.org_id = ${orgId} and t.project_id = ${projectId} and t.deleted_at is null and t.completed_at is null
        group by u.id order by open desc, u.id limit 50`,
      );
      const done = await all(
        tx,
        sql<{ key: string; title: string; doneOn: string; milestone: string | null }>`
        select p.key || '-' || t.number as key, t.title, t.completed_at::date::text as "doneOn", m.name as milestone
        from core.tasks t join core.projects p on p.org_id = t.org_id and p.id = t.project_id
        join core.workflow_statuses s on s.org_id = t.org_id and s.id = t.status_id
        left join core.milestones m on m.org_id = t.org_id and m.id = t.milestone_id
        where t.org_id = ${orgId} and t.project_id = ${projectId} and t.deleted_at is null
          and s.category = 'done' and t.completed_at >= ${from}
        order by t.completed_at desc, t.id limit ${maxDone}`,
      );
      const open = await readOpen(tx, today, visible, {
        where: sql`t.org_id = ${orgId} and t.project_id = ${projectId}`,
        limit: maxOpen,
      });

      const pending = milestones.filter(({ completed }) => !completed);
      const donePerWeek = pace.map(({ n }) => n);
      const expectations = forecast(pending, { today, donePerWeek: donePerWeek.slice(-4) });
      return {
        today,
        project,
        counts,
        lastDays: { days, ...period },
        donePerWeek,
        milestones: milestones.map((milestone) => ({
          ...milestone,
          ...(milestone.completed ? {} : expectations[pending.indexOf(milestone)]),
        })),
        people: people.map(({ estimate, ...person }) => ({ ...person, estimate: Number(estimate ?? 0) })),
        done,
        openTasks: open,
        openTasksNotListed: Math.max(0, (counts['open'] ?? 0) - open.length),
      };
    };
    return await this.db.tenant(access, read, { heavy: true });
  }

  /** What one person has on their plate, across the projects they can see. */
  async ofPerson({ access }: RunAccess) {
    const { orgId, userId } = access;
    return await this.db.tenant(access, async (tx) => {
      const visible = await readVisibleProjectIds(tx, access);
      const { date: today } = await readToday(tx, orgId);
      const inSight = sql`t.org_id = ${orgId} and t.project_id = any(${visible}::uuid[])
        and p.archived_at is null and p.status in ('planned', 'active')`;
      const mine = await readOpen(tx, today, visible, {
        where: sql`${inSight} and t.assignee_user_id = ${userId}`,
        limit: maxOwn,
      });
      // Only where they belong. Every open project of a large organization would drown their own work.
      const free = await readOpen(tx, today, visible, {
        where: sql`${inSight} and t.assignee_user_id is null and t.priority >= ${taskPriorities.indexOf('high')}
          and exists (select 1 from core.project_members pm
            where pm.org_id = t.org_id and pm.project_id = t.project_id and pm.user_id = ${userId})`,
        limit: 10,
      });
      return { today, yourOpenTasks: mine, importantTasksWithoutAssignee: free };
    });
  }
}

const projectRow = (orgId: string, projectId: string) => sql<{
  key: string;
  name: string;
  status: string;
  startDate: string | null;
  dueDate: string | null;
  lead: string | null;
  description: string;
}>`
  select p.key, p.name, p.status, p.start_date::text as "startDate", p.due_date::text as "dueDate",
    u.display_name as lead, left(p.description, 2000) as description
  from core.projects p left join identity.users u on u.id = p.lead_user_id
  where p.org_id = ${orgId} and p.id = ${projectId}`;

/** The most pressing first: overdue, then by priority, then by date. */
async function readOpen(
  tx: TenantTx,
  today: string,
  visible: readonly string[],
  { where, limit }: { where: RawBuilder<unknown>; limit: number },
) {
  const linked = (from: string, to: string, pick: RawBuilder<unknown>) => sql`(
    select ${pick} from core.task_dependencies d
    join core.tasks o on o.org_id = d.org_id and o.id = ${sql.ref(`d.${to}`)}
    join core.projects op on op.org_id = o.org_id and op.id = o.project_id
    where d.org_id = t.org_id and ${sql.ref(`d.${from}`)} = t.id and o.completed_at is null and o.deleted_at is null
      and o.project_id = any(${visible}::uuid[]))`;
  const rows = await all(
    tx,
    sql<OpenTask>`
    select p.key || '-' || t.number as key, t.title, s.name as status, s.category = 'in_progress' as started,
      t.priority, a.display_name as assignee, m.name as milestone, t.estimate,
      t.start_date::text as "startDate", t.due_date::text as "dueDate",
      greatest(${today}::date - t.due_date, 0) as "daysLate",
      greatest(${today}::date - t.updated_at::date, 0) as "daysUnchanged",
      ${linked('blocked_task_id', 'blocker_task_id', sql`array_agg(op.key || '-' || o.number order by o.id)`)}
        as "blockedBy",
      ${linked('blocker_task_id', 'blocked_task_id', sql`count(*)::int`)} as "holdsUp"
    from core.tasks t
    join core.projects p on p.org_id = t.org_id and p.id = t.project_id
    join core.workflow_statuses s on s.org_id = t.org_id and s.id = t.status_id
    left join identity.users a on a.id = t.assignee_user_id
    left join core.milestones m on m.org_id = t.org_id and m.id = t.milestone_id
    where ${where} and t.deleted_at is null and t.completed_at is null
    order by coalesce(t.due_date < ${today}::date, false) desc, t.priority desc, t.due_date nulls last, t.id
    limit ${limit}`,
  );
  return rows.map(({ priority, estimate, daysLate, daysUnchanged, blockedBy, holdsUp, started, ...task }) =>
    compact({
      ...task,
      priority: taskPriorities[priority] ?? 'none',
      estimate: estimate === null ? null : Number(estimate),
      daysLate: daysLate || null,
      daysUnchanged: started && daysUnchanged >= idleDays ? daysUnchanged : null,
      blockedBy,
      holdsUp: holdsUp || null,
    }),
  );
}

/** Leaves out what is empty, so that long lists cost less to read. */
export const compact = <T extends object>(row: T): Partial<T> =>
  Object.fromEntries(Object.entries(row).filter(([, value]) => value !== null)) as Partial<T>;

const all = async <T>(tx: TenantTx, query: RawBuilder<T>): Promise<T[]> => (await query.execute(tx)).rows;
async function one<T>(tx: TenantTx, query: RawBuilder<T>): Promise<T> {
  const [row] = await all(tx, query);
  if (!row) throw new AppError('not_found');
  return row;
}
