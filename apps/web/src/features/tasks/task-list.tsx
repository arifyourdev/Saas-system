'use client';

import type { Label, Task } from '@saas/contracts';
import { CornerLeftUp, ListTree, OctagonAlert } from 'lucide-react';
import { clsx } from 'clsx';

import { ok } from '@/api/client';
import { useList } from '@/api/use-list';
import { today } from '@/lib/format';
import { Avatar } from '@/ui/avatar';
import { Empty, Loaded, More, Skeleton } from '@/ui/loaded';
import type { ReactNode } from 'react';
import { useOrg } from '../org/org-context';
import { useLabels } from '../projects/queries';
import { DueDay, isClosed, LabelChips, PriorityIcon, StatusIcon } from './bits';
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
          <div aria-busy={tasks.isPlaceholderData}>
            <ul
              aria-label={label}
              className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-panel"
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

interface TaskRowProps {
  task: Task;
  href: string;
  labels: Label[] | undefined;
  open: boolean;
  onOpen?: (taskId: string) => void;
}

function TaskRow({ task, href, labels, open, onOpen }: TaskRowProps) {
  const { id, key, title, status, priority, assignee, dueDate, labelIds, subtasks, openBlockers } = task;
  const closed = isClosed(status.category);
  return (
    <li
      className={clsx(
        'relative flex min-h-11 flex-wrap items-center gap-x-3 gap-y-1 px-3 py-2 hover:bg-hover sm:px-4',
        open && 'bg-brand-wash',
      )}
    >
      <span title={status.name}>
        <StatusIcon category={status.category} />
        <span className="sr-only">{status.name}</span>
      </span>
      <span className="w-16 shrink-0 truncate font-mono text-xs text-ink-soft">{key}</span>
      <a
        href={href}
        className={clsx(
          'min-w-0 flex-1 basis-48 font-medium outline-none after:absolute after:inset-0 focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-brand-ink sm:truncate',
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
      <span className="flex flex-wrap items-center gap-x-3 gap-y-1 text-[0.8125rem] text-ink-soft">
        <span className="hidden gap-1 md:flex">
          <LabelChips ids={labelIds} labels={labels} />
        </span>
        {task.parentId ? (
          <span title="Part of a larger task">
            <CornerLeftUp aria-hidden className="size-3.5" />
            <span className="sr-only">Part of a larger task</span>
          </span>
        ) : null}
        {subtasks.total > 0 ? (
          <span className="inline-flex items-center gap-1">
            <ListTree aria-hidden className="size-3.5" />
            <span className="sr-only">Subtasks:</span>
            {subtasks.closed}/{subtasks.total}
          </span>
        ) : null}
        {openBlockers > 0 ? (
          <span className="text-warn">
            <OctagonAlert aria-hidden className="size-3.5" />
            <span className="sr-only">Waits for {openBlockers} other</span>
          </span>
        ) : null}
        {dueDate ? <DueDay day={dueDate} closed={closed} /> : null}
        <PriorityIcon priority={priority} alone />
        <Avatar person={assignee} alone />
      </span>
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
