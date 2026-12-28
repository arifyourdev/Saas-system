import type { Label, Task, WorkflowStatus } from '@saas/contracts';
import { ArrowRight, CornerLeftUp, ListTree, MoreHorizontal, OctagonAlert } from 'lucide-react';
import { clsx } from 'clsx';
import type { MouseEvent, ReactNode } from 'react';

import { Avatar } from '@/ui/avatar';
import { IconButton } from '@/ui/button';
import { Menu, MenuGroup, MenuItem } from '@/ui/menu';
import { DueDay, isClosed, LabelChips, PriorityIcon, StatusIcon } from '../tasks/bits';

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
  const { key, title, priority, assignee, dueDate, subtasks, openBlockers, status, labelIds } = task;
  return (
    <div
      className={clsx(
        'group relative grid gap-2 rounded-md border bg-panel p-3 shadow-card',
        open ? 'border-brand-ink' : 'border-line hover:border-line-strong/70',
        lifted && 'rotate-1 cursor-grabbing shadow-float',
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
      <div className="flex min-h-5.5 flex-wrap items-center gap-x-2.5 gap-y-1 text-[0.8125rem] text-ink-soft">
        <span className="font-mono text-xs">{key}</span>
        {task.parentId ? (
          <span className="inline-flex items-center gap-1" title="Part of a larger task">
            <CornerLeftUp aria-hidden className="size-3.5" />
            <span className="sr-only">Part of</span>
            <span className="font-mono text-xs">{parentKey ?? 'a larger task'}</span>
          </span>
        ) : null}
        {priority === 'none' ? null : <PriorityIcon priority={priority} alone />}
        {dueDate ? <DueDay day={dueDate} closed={isClosed(status.category)} /> : null}
        {subtasks.total > 0 ? (
          <span className="inline-flex items-center gap-1" title="Finished subtasks">
            <ListTree aria-hidden className="size-3.5" />
            <span className="sr-only">Subtasks:</span>
            {subtasks.closed}/{subtasks.total}
          </span>
        ) : null}
        {openBlockers > 0 ? (
          <span className="text-warn" title={`Waits for ${openBlockers} other`}>
            <OctagonAlert aria-hidden className="size-3.5" />
            <span className="sr-only">Waits for {openBlockers} other</span>
          </span>
        ) : null}
        <span className="ml-auto">{assignee ? <Avatar person={assignee} alone /> : null}</span>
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
