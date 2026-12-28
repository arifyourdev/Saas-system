'use client';

import type { Task } from '@saas/contracts';
import { clsx } from 'clsx';
import Link from 'next/link';

import { ok } from '@/api/client';
import { useList } from '@/api/use-list';
import { today } from '@/lib/format';
import { Empty, Loaded, More, Skeleton } from '@/ui/loaded';
import { textLink } from '../auth/text-link';
import { DueDay, PriorityIcon, priorityNames, StatusChip, TaskMark } from '../tasks/bits';
import { groupByDue, toTaskQuery } from '../tasks/filters';
import { useOpenTask } from '../tasks/use-filters';
import { useOrg } from './org-context';

const names = { overdue: 'Overdue', today: 'Today', week: 'In the next 7 days', later: 'Later' } as const;
const limit = 20;

/** What has a date and waits for this person, the most pressing first. */
export function MyTasks() {
  const { orgId, keys } = useOrg();
  const { taskId, open } = useOpenTask();
  const query = toTaskQuery({ assignee: 'me', sort: 'due' }, today());
  const tasks = useList([...keys.tasks, query, limit], (api, cursor) =>
    ok(
      api.GET('/v1/orgs/{orgId}/tasks', { params: { path: { orgId }, query: { ...query, cursor, limit } } }),
    ),
  );
  return (
    <Loaded query={tasks} skeleton={<Skeleton rows={5} className="h-11" />}>
      {(list) =>
        list.length === 0 ? (
          <Empty title="Nothing with a date is waiting for you">
            <Link href={`/orgs/${orgId}/tasks?assignee=me`} className={textLink}>
              See your tasks without a date
            </Link>
          </Empty>
        ) : (
          <div className="grid gap-4">
            {groupByDue(list, today()).map(({ group, tasks }) => (
              <section key={group} className="grid gap-1">
                <h3
                  className={clsx(
                    'flex items-center gap-2 text-xs font-semibold',
                    group === 'overdue' ? 'text-bad' : 'text-ink-soft',
                  )}
                >
                  {names[group]}
                  <span className="rounded-full bg-hover px-1.5 leading-4.5 text-ink-soft tabular-nums">
                    {tasks.length}
                  </span>
                </h3>
                <ul aria-label={`Your tasks: ${names[group]}`} className="-mx-2 grid">
                  {tasks.map((task) => (
                    <Entry key={task.id} task={task} selected={task.id === taskId} onOpen={open} />
                  ))}
                </ul>
              </section>
            ))}
            <More query={tasks} />
          </div>
        )
      }
    </Loaded>
  );
}

function Entry({
  task,
  selected,
  onOpen,
}: {
  task: Task;
  selected: boolean;
  onOpen: (taskId: string) => void;
}) {
  const { orgId } = useOrg();
  const { id, key, title, status, priority, dueDate, parentId } = task;
  return (
    <li
      className={clsx(
        'relative flex min-h-11 items-center gap-3 rounded-md px-2 py-1.5 transition-colors duration-75 hover:bg-hover',
        selected && 'bg-brand-wash',
      )}
    >
      <TaskMark subtask={parentId !== null} />
      <span className="grid min-w-0 flex-1">
        <a
          href={`/orgs/${orgId}/tasks/${id}`}
          className="truncate font-medium outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-brand-ink"
          onClick={(event) => {
            if (event.ctrlKey || event.metaKey || event.shiftKey) return;
            event.preventDefault();
            onOpen(id);
          }}
        >
          {title}
        </a>
        <span className="flex items-center gap-1.5 text-xs text-ink-soft">
          {key}
          {dueDate ? <DueDay day={dueDate} chip /> : null}
        </span>
      </span>
      <span title={priorityNames[priority]} className={clsx('shrink-0', priority === 'none' && 'hidden')}>
        <PriorityIcon priority={priority} alone />
      </span>
      <span className="max-sm:hidden">
        <StatusChip status={status} />
      </span>
    </li>
  );
}
