import { Injectable } from '@nestjs/common';
import { taskPriorities, type ProjectSummary } from '@saas/contracts';
import { sql } from 'kysely';

import { CoreDb, type TenantTx } from '../../../platform/database/core-db.js';
import { AppError } from '../../../platform/errors/app-error.js';
import type { OrgAccess } from '../../../platform/http/access.js';
import { requireInProject } from '../../access/index.js';
import { readStatuses } from './workflow-queries.js';

const weeks = 8;
const mostPeople = 8;

type Person = ProjectSummary['people'][number];
interface Counted {
  tasks: ProjectSummary['tasks'];
  /** By the ID of the status. */
  statuses: Record<string, number>;
  /** Open ones, by the number of the priority. */
  priorities: Record<string, number>;
  people: (Person['person'] & Omit<Person, 'person'>)[];
  weeks: ProjectSummary['weeks'];
}

/**
 * How a project is going, counted by the database. Says how much open work each person has, which everybody sees on the
 * board anyway, and not how much anyone got done.
 */
@Injectable()
export class Summaries {
  constructor(private readonly db: CoreDb) {}

  async read(access: OrgAccess, projectId: string): Promise<ProjectSummary> {
    const { orgId } = access;
    const [statuses, counted] = await this.db.tenant(
      access,
      async (tx) => {
        await requireInProject(tx, access, projectId, 'project.read');
        const all = await readStatuses(tx, orgId, projectId);
        const done = all.filter(({ category }) => category === 'done').map(({ id }) => id);
        return [all, await count(tx, orgId, projectId, done)] as const;
      },
      { heavy: true },
    );
    return {
      tasks: counted.tasks,
      statuses: statuses.map((status) => ({ status, total: counted.statuses[status.id] ?? 0 })),
      priorities: taskPriorities.toReversed().map((priority) => ({
        priority,
        open: counted.priorities[taskPriorities.indexOf(priority)] ?? 0,
      })),
      people: counted.people.map(({ userId, displayName, ...work }) => ({
        person: { userId, displayName },
        ...work,
      })),
      weeks: counted.weeks,
    };
  }
}

/** Reads the tasks once and counts them in every way. A query for each number read all of them five times. */
async function count(tx: TenantTx, orgId: string, projectId: string, done: string[]): Promise<Counted> {
  // Days are those of the organization, which can differ from the server's.
  const {
    rows: [here],
  } = await sql<{ zone: string; today: string }>`
    select zone, (now() at time zone zone)::date::text as today from (
      select coalesce(settings->>'timezone', 'UTC') as zone from core.organizations where id = ${orgId}
    ) o`.execute(tx);
  if (!here) throw new AppError('not_found');
  const today = sql`${here.today}::date`;
  const daysAgo = (moment: string) => sql`${today} - (${sql.ref(moment)} at time zone ${here.zone})::date`;
  const recent = (moment: string) => sql`${sql.ref(moment)} > now() - make_interval(weeks => ${weeks + 1})`;

  const {
    rows: [counted],
  } = await sql<Counted>`
    with task as materialized (
      select status_id, priority, assignee_user_id, due_date, created_at, completed_at from core.tasks
      where org_id = ${orgId} and project_id = ${projectId} and deleted_at is null
    ), todo as (
      select * from task where completed_at is null
    ), person as (
      select u.id as "userId", u.display_name as "displayName", w.open, w.overdue
      from (
        select assignee_user_id as id, count(*) as open, count(*) filter (where due_date < ${today}) as overdue
        from todo group by 1
      ) w join identity.users u on u.id = w.id
      order by w.open desc, u.id limit ${mostPeople}
    ), moment as (
      select ${daysAgo('created_at')} as ago, 1 as created, 0 as finished from task where ${recent('created_at')}
      union all
      select ${daysAgo('completed_at')}, 0, 1 from task
      where status_id = any(${done}::uuid[]) and ${recent('completed_at')}
    ), week as (
      -- Seven days each, and the last one ends today.
      select (${today} - n * 7 - 6)::text as "from", (${today} - n * 7)::text as "to",
        coalesce(m.created, 0) as created, coalesce(m.finished, 0) as finished
      from generate_series(0, ${weeks - 1}::int) as n left join (
        select ago / 7 as n, sum(created) as created, sum(finished) as finished from moment where ago >= 0 group by 1
      ) m using (n)
    )
    select (
        select to_json(c) from (
          select count(*) filter (where completed_at is null) as open, count(completed_at) as closed,
            count(*) filter (where completed_at is null and due_date < ${today}) as overdue,
            count(*) filter (where completed_at is null and due_date between ${today} and ${today} + 7) as "dueSoon",
            count(*) filter (where completed_at is null and assignee_user_id is null) as unassigned
          from task
        ) c
      ) as tasks,
      (select coalesce(json_object_agg(status_id, n), '{}') from (
        select status_id, count(*) as n from task group by 1) c) as statuses,
      (select coalesce(json_object_agg(priority, n), '{}') from (
        select priority, count(*) as n from todo group by 1) c) as priorities,
      (select coalesce(json_agg(p order by p.open desc, p."userId"), '[]') from person p) as people,
      (select json_agg(w order by w."from") from week w) as weeks`.execute(tx);
  if (!counted) throw new Error('A query without FROM returned nothing');
  return counted;
}
