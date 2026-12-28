import { Injectable } from '@nestjs/common';
import { taskPriorities, type ProjectSummary } from '@saas/contracts';
import { sql, type RawBuilder } from 'kysely';

import { CoreDb, type TenantTx } from '../../../platform/database/core-db.js';
import { AppError } from '../../../platform/errors/app-error.js';
import type { OrgAccess } from '../../../platform/http/access.js';
import { requireInProject } from '../../access/index.js';
import { readStatuses } from './workflow-queries.js';

const weeks = 8;
const mostPeople = 8;

type Counts = ProjectSummary['tasks'];
type Week = ProjectSummary['weeks'][number];

/**
 * How a project is going, counted by the database. Says how much open work each person has, which everybody sees on the
 * board anyway, and not how much anyone got done.
 */
@Injectable()
export class Summaries {
  constructor(private readonly db: CoreDb) {}

  async read(access: OrgAccess, projectId: string): Promise<ProjectSummary> {
    const { orgId } = access;
    return await this.db.tenant(access, async (tx) => {
      await requireInProject(tx, access, projectId, 'project.read');
      // Days are those of the organization, which can differ from the server's.
      const [here] = await all(
        tx,
        sql<{ zone: string; today: string }>`
        select zone, (now() at time zone zone)::date::text as today
        from (select coalesce(settings->>'timezone', 'UTC') as zone from core.organizations where id = ${orgId}) o`,
      );
      if (!here) throw new AppError('not_found');
      const { zone, today } = here;
      const day = sql`${today}::date`;
      const dayOf = (moment: string) => sql`(${sql.ref(moment)} at time zone ${zone})::date`;
      const tasks = sql`core.tasks t
        join core.workflow_statuses s on s.org_id = t.org_id and s.id = t.status_id
        where t.org_id = ${orgId} and t.project_id = ${projectId} and t.deleted_at is null`;

      const [counts] = await all(
        tx,
        sql<Counts>`
        select count(*) filter (where t.completed_at is null)::int as open,
          count(t.completed_at)::int as closed,
          count(*) filter (where t.completed_at is null and t.due_date < ${day})::int as overdue,
          count(*) filter (where t.completed_at is null
            and t.due_date between ${day} and ${day} + 7)::int as "dueSoon",
          count(*) filter (where t.completed_at is null and t.assignee_user_id is null)::int as unassigned
        from ${tasks}`,
      );
      const totals = await all(
        tx,
        sql<{ id: string; n: number }>`select t.status_id as id, count(*)::int as n from ${tasks} group by 1`,
      );
      const priorities = await all(
        tx,
        sql<{ priority: number; n: number }>`
        select t.priority, count(*)::int as n from ${tasks} and t.completed_at is null group by 1`,
      );
      const people = await all(
        tx,
        sql<{ userId: string; displayName: string; open: number; overdue: number }>`
        select u.id as "userId", u.display_name as "displayName", count(*)::int as open,
          count(*) filter (where t.due_date < ${day})::int as overdue
        from core.tasks t join identity.users u on u.id = t.assignee_user_id
        where t.org_id = ${orgId} and t.project_id = ${projectId} and t.deleted_at is null and t.completed_at is null
        group by u.id order by open desc, u.id limit ${mostPeople}`,
      );
      // Weeks of seven days that end today, the oldest first.
      const perWeek = await all(
        tx,
        sql<Week>`
        with moments as (
          select ${dayOf('t.created_at')} as day, 1 as created, 0 as finished from ${tasks}
            and t.created_at > now() - make_interval(weeks => ${weeks + 1})
          union all
          select ${dayOf('t.completed_at')}, 0, 1 from ${tasks} and s.category = 'done'
            and t.completed_at > now() - make_interval(weeks => ${weeks + 1}))
        select (${day} - w * 7 - 6)::text as "from", (${day} - w * 7)::text as "to",
          coalesce(sum(m.created), 0)::int as created, coalesce(sum(m.finished), 0)::int as finished
        from generate_series(${weeks - 1}::int, 0, -1) as w
        left join moments m on m.day between ${day} - w * 7 - 6 and ${day} - w * 7
        group by w order by w desc`,
      );
      const statuses = await readStatuses(tx, orgId, projectId);
      return {
        tasks: counts ?? { open: 0, closed: 0, overdue: 0, dueSoon: 0, unassigned: 0 },
        statuses: statuses.map((status) => ({
          status,
          total: totals.find(({ id }) => id === status.id)?.n ?? 0,
        })),
        priorities: taskPriorities.toReversed().map((priority) => ({
          priority,
          open: priorities.find((row) => row.priority === taskPriorities.indexOf(priority))?.n ?? 0,
        })),
        people: people.map(({ userId, displayName, ...work }) => ({
          person: { userId, displayName },
          ...work,
        })),
        weeks: perWeek,
      };
    });
  }
}

const all = async <T>(tx: TenantTx, query: RawBuilder<T>): Promise<T[]> => (await query.execute(tx)).rows;
