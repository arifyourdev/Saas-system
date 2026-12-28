'use client';

import type { Label, Task } from '@saas/contracts';
import { clsx } from 'clsx';
import { ListTree, OctagonAlert } from 'lucide-react';

import { ok } from '@/api/client';
import { useList } from '@/api/use-list';
import { today } from '@/lib/format';
import { Avatar } from '@/ui/avatar';
import { Empty, Loaded, More, Skeleton } from '@/ui/loaded';
import type { ReactNode } from 'react';
import { useOrg } from '../org/org-context';
import { useLabels } from '../projects/queries';
import { DueDay, isClosed, LabelChips, PriorityIcon, priorityNames, StatusChip, TaskKey } from './bits';
import { toTaskQuery, type TaskFilters } from './filters';

interface TaskListProps {
  filters: TaskFilters;
  label: string;
  empty: ReactNode;
  /** How many to read at once. */
  limit?: number;
  openTaskId?: string | null;
  /** Opens a task beside the list. Without it, a task opens as a page. */
  onOpen?: (taskId: string) => void;
}

export function TaskList({ filters, label, empty, limit = 50, openTaskId = null, onOpen }: TaskListProps) {
  const { orgId, keys } = useOrg();
  const labels = useLabels();
  const query = toTaskQuery(filters, today());
  const tasks = useList(
    [...keys.tasks, query, limit],
    (api, cursor) =>
      ok(
        api.GET('/v1/orgs/{orgId}/tasks', {
          params: { path: { orgId }, query: { ...query, cursor, limit } },
        }),
      ),
    { keepPrevious: true },
  );
  return (
    <Loaded query={tasks} skeleton={<Skeleton rows={Math.min(limit, 8)} className="h-10" />}>
      {(list) =>
        list.length === 0 ? (
          empty
        ) : (
          <div aria-busy={tasks.isPlaceholderData} className="@container">
            {/* Every row says in words what these headings say to the eye. */}
            <div
              aria-hidden
              className={clsx(
                columns,
                'hidden h-9 rounded-t-lg border border-line bg-sunken px-4 text-xs font-semibold text-ink-soft @4xl:grid',
              )}
            >
              <span>Key</span>
              <span>Task</span>
              <span>Status</span>
              <span>Priority</span>
              <span>Assignee</span>
              <span>Due</span>
            </div>
            <ul
              aria-label={label}
              className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-panel @4xl:rounded-t-none @4xl:border-t-0"
            >
              {list.map((task) => (
                <TaskRow
                  key={task.id}
                  task={task}
                  href={`/orgs/${orgId}/tasks/${task.id}`}
                  labels={labels.data}
                  open={task.id === openTaskId}
                  onOpen={onOpen}
                />
              ))}
            </ul>
            <More query={tasks} />
          </div>
        )
      }
    </Loaded>
  );
}

const columns = 'grid-cols-[6rem_minmax(0,1fr)_8.5rem_6.5rem_10rem_7rem] items-center gap-x-4';

interface TaskRowProps {
  task: Task;
  href: string;
  labels: Label[] | undefined;
  open: boolean;
  onOpen?: (taskId: string) => void;
}

function TaskRow({ task, href, labels, open, onOpen }: TaskRowProps) {
  const { id, title, status, priority, assignee, dueDate, labelIds, subtasks, openBlockers } = task;
  const closed = isClosed(status.category);
  const who = assignee?.displayName ?? 'Nobody';
  return (
    <li
      className={clsx(
        columns,
        'relative flex min-h-11 flex-wrap gap-y-1.5 px-3 py-2 transition-colors duration-75 hover:bg-hover/60 sm:px-4 @4xl:grid @4xl:min-h-10 @4xl:py-1',
        open && 'bg-brand-wash',
      )}
    >
      <TaskKey task={task} />
      <span className="flex min-w-0 flex-1 basis-48 items-center gap-2 max-sm:basis-full @4xl:flex-none">
        <a
          href={href}
          className={clsx(
            'font-medium outline-none after:absolute after:inset-0 focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-brand-ink sm:truncate',
            closed && 'text-ink-soft',
          )}
          onClick={(event) => {
            if (!onOpen || event.ctrlKey || event.metaKey || event.shiftKey) return;
            event.preventDefault();
            onOpen(id);
          }}
        >
          {title}
        </a>
        {subtasks.total > 0 ? (
          <span
            className="inline-flex shrink-0 items-center gap-1 text-xs text-ink-soft"
            title="Finished subtasks"
          >
            <ListTree aria-hidden className="size-3.5" />
            <span className="sr-only">Subtasks:</span>
            {subtasks.closed}/{subtasks.total}
          </span>
        ) : null}
        {openBlockers > 0 ? (
          <span className="shrink-0 text-warn" title={`Waits for ${openBlockers} other`}>
            <OctagonAlert aria-hidden className="size-3.5" />
            <span className="sr-only">Waits for {openBlockers} other</span>
          </span>
        ) : null}
        <span className="hidden shrink-0 gap-1 @2xl:flex">
          <LabelChips ids={labelIds} labels={labels} />
        </span>
      </span>
      <span>
        <StatusChip status={status} />
      </span>
      <span
        className={clsx('items-center gap-1.5', priority === 'none' ? 'hidden @4xl:flex' : 'flex')}
        title={priorityNames[priority]}
      >
        <PriorityIcon priority={priority} />
        <span className="sr-only">Priority:</span>
        <span className="sr-only text-ink-soft @4xl:not-sr-only">
          {priority === 'none' ? 'None' : priorityNames[priority]}
        </span>
      </span>
      <span className="flex min-w-0 items-center gap-2" title={who}>
        <Avatar person={assignee} />
        <span className="sr-only">Assignee:</span>
        <span className={clsx('sr-only truncate @4xl:not-sr-only', !assignee && 'text-ink-soft')}>{who}</span>
      </span>
      <span>{dueDate ? <DueDay day={dueDate} closed={closed} /> : null}</span>
    </li>
  );
}

export function NoTasks({
  filtered,
  children,
  action,
}: {
  filtered: boolean;
  children: ReactNode;
  action?: ReactNode;
}) {
  return filtered ? (
    <Empty title="No task matches">Change or clear the filters to see more.</Empty>
  ) : (
    <Empty title="No tasks here" action={action}>
      {children}
    </Empty>
  );
}
