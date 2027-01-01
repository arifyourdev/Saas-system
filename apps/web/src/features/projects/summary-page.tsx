'use client';

import type { ProjectSummary } from '@saas/contracts';
import { useQuery } from '@tanstack/react-query';
import { clsx } from 'clsx';
import { CalendarClock, CircleCheck, CirclePlus, Flame, type LucideIcon } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';

import { ok } from '@/api/client';
import { formatNumber, plural } from '@/lib/format';
import { useApi } from '@/services';
import { Avatar } from '@/ui/avatar';
import { Button } from '@/ui/button';
import { Card } from '@/ui/card';
import { Empty, Loaded, Skeleton } from '@/ui/loaded';
import { ProgressBar } from '@/ui/meter';
import { textLink } from '../auth/text-link';
import { useOrg } from '../org/org-context';
import { DueDay, PriorityIcon, priorityNames } from '../tasks/bits';
import { ProjectActivityList } from './project-activity';
import { useProjectState } from './project-shell';
import { useMilestones } from './queries';
import { Bars, StatusRing, WeeksChart } from './summary-charts';
import { compare } from './summary-math';

/** How the project is going, without counting anything by hand. Every number leads to the tasks behind it. */
export function SummaryPage() {
  const { orgId, keys } = useOrg();
  const { project } = useProjectState();
  const api = useApi();
  const summary = useQuery({
    queryKey: keys.project(project.id).summary,
    queryFn: () =>
      ok(
        api.GET('/v1/orgs/{orgId}/projects/{projectId}/summary', {
          params: { path: { orgId, projectId: project.id } },
        }),
      ),
  });
  const base = `/orgs/${orgId}/projects/${project.id}`;
  return (
    <div className="grid max-w-7xl gap-4 p-4 sm:p-6">
      <Loaded query={summary} skeleton={<Loading />}>
        {(counted) =>
          counted.tasks.open + counted.tasks.closed === 0 ? (
            <Empty title="Nothing to count yet">
              Add the first tasks with Create. This page then shows how they are getting on.
            </Empty>
          ) : (
            <Overview summary={counted} base={base} projectId={project.id} />
          )
        }
      </Loaded>
    </div>
  );
}

const Loading = () => (
  <div className="grid gap-4">
    <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
      {[1, 2, 3, 4].map((tile) => (
        <Skeleton key={tile} className="h-24" />
      ))}
    </div>
    <div className="grid gap-4 lg:grid-cols-2">
      {[1, 2, 3, 4].map((card) => (
        <Skeleton key={card} className="h-64" />
      ))}
    </div>
  </div>
);

function Overview({
  summary,
  base,
  projectId,
}: {
  summary: ProjectSummary;
  base: string;
  projectId: string;
}) {
  const { tasks, statuses, priorities, people, weeks } = summary;
  const [asTable, setAsTable] = useState(false);
  const list = `${base}/list`;
  const [before, now] = [weeks.at(-2), weeks.at(-1)];
  return (
    <>
      <ul aria-label="At a glance" className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <Fact
          icon={CircleCheck}
          look="bg-good-wash text-good"
          value={now?.finished ?? 0}
          name="finished"
          when="In the last 7 days"
          note={compare(now?.finished ?? 0, before?.finished ?? 0)}
          href={`${list}?state=closed`}
        />
        <Fact
          icon={CirclePlus}
          look="bg-brand-wash text-brand-ink"
          value={now?.created ?? 0}
          name="created"
          when="In the last 7 days"
          note={compare(now?.created ?? 0, before?.created ?? 0)}
          href={`${list}?state=all`}
        />
        <Fact
          icon={CalendarClock}
          look="bg-warn-wash text-warn"
          value={tasks.dueSoon}
          name="due soon"
          when="In the next 7 days"
          note={tasks.dueSoon === 0 ? 'Nothing has a date this week' : 'Including today'}
          href={`${list}?due=week`}
        />
        <Fact
          icon={Flame}
          look={tasks.overdue > 0 ? 'bg-bad-wash text-bad' : 'bg-hover text-ink-soft'}
          value={tasks.overdue}
          name="overdue"
          when="Past their date"
          note={
            tasks.overdue === 0 ? 'Everything is on time' : `Of ${plural(tasks.open, 'open task')} in total`
          }
          href={`${list}?due=overdue`}
        />
      </ul>
      <div className="grid items-start gap-4 lg:grid-cols-2">
        <div className="grid min-w-0 gap-4">
          <Card title="Status" description="Where all tasks of the project stand.">
            <StatusRing statuses={statuses} listHref={list} />
          </Card>
          <Card
            title="Created and finished"
            description="Per week, for the last eight weeks."
            actions={
              <Button
                size="sm"
                look="quiet"
                aria-pressed={asTable}
                onClick={() => {
                  setAsTable(!asTable);
                }}
              >
                {asTable ? 'Show as a chart' : 'Show as a table'}
              </Button>
            }
          >
            <WeeksChart weeks={weeks} asTable={asTable} />
          </Card>
          <Card title="Priority" description={`Of the ${plural(tasks.open, 'open task')}.`}>
            <Bars
              label="Open tasks by priority"
              rows={priorities.map(({ priority, open }) => ({
                key: priority,
                value: open,
                href: `${list}?priority=${priority}`,
                name: (
                  <>
                    <PriorityIcon priority={priority} />
                    <span className="truncate">{priorityNames[priority]}</span>
                  </>
                ),
              }))}
            />
          </Card>
        </div>
        <div className="grid min-w-0 gap-4">
          <Card title="Workload" description="Open tasks per person, to see who has too much.">
            <Bars
              label="Open tasks per person"
              rows={[
                ...people.map(({ person, open, overdue }) => ({
                  key: person.userId,
                  value: open,
                  href: `${list}?assignee=${person.userId}`,
                  name: (
                    <>
                      <Avatar person={person} />
                      <span className="truncate">{person.displayName}</span>
                    </>
                  ),
                  note:
                    overdue > 0 ? (
                      <span className="text-xs font-medium text-bad">{overdue} overdue</span>
                    ) : null,
                })),
                {
                  key: 'none',
                  value: tasks.unassigned,
                  href: `${list}?assignee=none`,
                  name: (
                    <>
                      <Avatar person={null} />
                      <span className="truncate text-ink-soft">Nobody yet</span>
                    </>
                  ),
                },
              ]}
            />
          </Card>
          <NextMilestones base={base} projectId={projectId} />
          <Card title="Recent activity" description="What changed lately, and who did it.">
            <ProjectActivityList projectId={projectId} />
          </Card>
        </div>
      </div>
    </>
  );
}

interface FactProps {
  icon: LucideIcon;
  look: string;
  value: number;
  name: string;
  when: string;
  note: string;
  href: string;
}

function Fact({ icon: Icon, look, value, name, when, note, href }: FactProps) {
  return (
    <li className="relative flex items-start gap-3 rounded-xl border border-line bg-panel p-3.5 transition-shadow duration-150 hover:shadow-lift sm:p-4">
      <span
        aria-hidden
        className={clsx('grid size-9 shrink-0 place-items-center rounded-lg max-sm:hidden', look)}
      >
        <Icon className="size-5" />
      </span>
      <div className="grid min-w-0 gap-0.5">
        <Link
          href={href}
          className="text-base font-semibold tracking-tight outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:outline-2 focus-visible:after:outline-brand-ink"
        >
          <span className="text-xl">{formatNumber(value)}</span> {name}
        </Link>
        <span className="text-[0.8125rem] text-ink-soft">{when}</span>
        <span className="text-xs text-pretty text-ink-soft">{note}</span>
      </div>
    </li>
  );
}

function NextMilestones({ base, projectId }: { base: string; projectId: string }) {
  const milestones = useMilestones(projectId, 'progress');
  const open = (milestones.data ?? []).filter(({ completedAt }) => completedAt === null).slice(0, 4);
  // Not every project works with them, and an empty box would only take up room.
  if (open.length === 0) return null;
  return (
    <Card
      title="Milestones"
      description="How far the next ones are."
      actions={
        <Link href={`${base}/milestones`} className={textLink}>
          See all
        </Link>
      }
    >
      <ul aria-label="Next milestones" className="grid gap-4">
        {open.map(({ id, name, dueDate, tasks }) => {
          const total = tasks.open + tasks.closed;
          return (
            <li key={id} className="grid gap-1.5">
              <div className="flex items-center justify-between gap-3">
                <Link
                  href={`${base}/list?milestoneId=${id}&state=all`}
                  className="truncate rounded-sm font-medium hover:underline"
                >
                  {name}
                </Link>
                {dueDate ? <DueDay day={dueDate} /> : null}
              </div>
              <ProgressBar value={tasks.closed} max={total} label={`Progress of ${name}`} />
              <span className="text-xs text-ink-soft">
                {total === 0 ? 'No tasks yet' : `${tasks.closed} of ${plural(total, 'task')} finished`}
              </span>
            </li>
          );
        })}
      </ul>
    </Card>
  );
}
