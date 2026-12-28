import type { Label, Task, WorkflowStatus } from '@saas/contracts';
import { ArrowRight, CornerLeftUp, ListTree, MoreHorizontal, OctagonAlert } from 'lucide-react';
import { clsx } from 'clsx';
import type { MouseEvent, ReactNode } from 'react';

import { Avatar } from '@/ui/avatar';
import { IconButton } from '@/ui/button';
import { Menu, MenuGroup, MenuItem } from '@/ui/menu';
import { DueDay, isClosed, LabelChips, PriorityIcon, StatusIcon, TaskKey } from '../tasks/bits';

const factClass = 'inline-flex h-5 items-center gap-1 rounded-sm border border-line px-1';

interface CardProps {
  task: Task;
  href: string;
  labels: Label[] | undefined;
  /** Of the task that this is a part of, if that is known here. */
  parentKey?: string;
  open?: boolean;
  /** Follows the pointer. */
  lifted?: boolean;
  onOpen?: () => void;
  menu?: ReactNode;
}

export function Card({
  task,
  href,
  labels,
  parentKey,
  open = false,
  lifted = false,
  onOpen,
  menu,
}: CardProps) {
  const { title, priority, assignee, dueDate, subtasks, openBlockers, status, labelIds } = task;
  return (
    <div
      className={clsx(
        'group relative grid gap-2.5 rounded-md bg-panel p-3 transition-shadow duration-100',
        open && 'outline-2 outline-brand-ink',
        lifted ? 'rotate-2 cursor-grabbing shadow-float' : 'shadow-card hover:shadow-lift',
      )}
    >
      <div className="flex items-start justify-between gap-2">
        {/* A real link, so that it can be opened in a new tab. It covers the card. */}
        <a
          href={href}
          draggable={false}
          className="font-medium text-pretty wrap-anywhere outline-none after:absolute after:inset-0 after:rounded-md focus-visible:after:outline-2 focus-visible:after:outline-brand-ink"
          onClick={(event: MouseEvent) => {
            if (event.ctrlKey || event.metaKey || event.shiftKey || event.button !== 0) return;
            event.preventDefault();
            onOpen?.();
          }}
        >
          {title}
        </a>
        {menu}
      </div>
      {labelIds.length > 0 ? (
        <div className="flex flex-wrap gap-1">
          <LabelChips ids={labelIds} labels={labels} />
        </div>
      ) : null}
      {dueDate || task.parentId || subtasks.total > 0 || openBlockers > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5 text-xs text-ink-soft">
          {dueDate ? <DueDay day={dueDate} closed={isClosed(status.category)} chip /> : null}
          {subtasks.total > 0 ? (
            <span className={factClass} title="Finished subtasks">
              <ListTree aria-hidden className="size-3.5" />
              <span className="sr-only">Subtasks:</span>
              {subtasks.closed}/{subtasks.total}
            </span>
          ) : null}
          {task.parentId ? (
            <span className={factClass} title="Part of a larger task">
              <CornerLeftUp aria-hidden className="size-3.5" />
              <span className="sr-only">Part of</span>
              {parentKey ?? 'a larger task'}
            </span>
          ) : null}
          {openBlockers > 0 ? (
            <span
              className={clsx(factClass, 'border-warn/40 bg-warn-wash font-medium text-warn')}
              title={`Waits for ${openBlockers} other`}
            >
              <OctagonAlert aria-hidden className="size-3.5" />
              <span className="sr-only">Waits for {openBlockers} other</span>
              <span aria-hidden>Waits</span>
            </span>
          ) : null}
        </div>
      ) : null}
      <div className="flex min-h-6 items-center gap-2">
        <TaskKey task={task} />
        <span className="ml-auto flex items-center gap-2">
          {priority === 'none' ? null : <PriorityIcon priority={priority} alone />}
          {assignee ? <Avatar person={assignee} alone /> : null}
        </span>
      </div>
    </div>
  );
}

/** Moves a card without dragging, which not everyone can do. */
export function MoveMenu({
  task,
  statuses,
  onMove,
}: {
  task: Task;
  statuses: WorkflowStatus[];
  onMove: (statusId: string) => void;
}) {
  return (
    <div
      className="relative z-10 -mt-1.5 -mr-1.5 opacity-0 transition-opacity group-focus-within:opacity-100 group-hover:opacity-100 has-data-popup-open:opacity-100 pointer-coarse:opacity-100"
      // A press here is for the menu, and does not start to drag the card.
      onPointerDown={(event) => {
        event.stopPropagation();
      }}
      onKeyDown={(event) => {
        event.stopPropagation();
      }}
    >
      <Menu
        trigger={
          <IconButton label={`Move ${task.key}`}>
            <MoreHorizontal />
          </IconButton>
        }
      >
        <MenuGroup label="Move to the end of">
          {statuses.map(({ id, name, category }) => (
            <MenuItem
              key={id}
              disabled={id === task.status.id}
              onClick={() => {
                onMove(id);
              }}
            >
              <StatusIcon category={category} />
              <span className="flex-1">{name}</span>
              {id === task.status.id ? (
                <span className="text-xs text-ink-soft">Now</span>
              ) : (
                <ArrowRight aria-hidden />
              )}
            </MenuItem>
          ))}
        </MenuGroup>
      </Menu>
    </div>
  );
}
