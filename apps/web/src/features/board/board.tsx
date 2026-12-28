'use client';

import {
  closestCorners,
  DndContext,
  DragOverlay,
  KeyboardSensor,
  MouseSensor,
  TouchSensor,
  useDroppable,
  useSensor,
  useSensors,
  type Announcements,
  type DragOverEvent,
} from '@dnd-kit/core';
import {
  SortableContext,
  sortableKeyboardCoordinates,
  useSortable,
  verticalListSortingStrategy,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import type { Board as BoardData, Label, Task, WorkflowStatus } from '@saas/contracts';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { clsx } from 'clsx';
import { ChevronsLeftRight, ChevronsRightLeft } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';

import { ok } from '@/api/client';
import { formatNumber } from '@/lib/format';
import { useApi } from '@/services';
import { Button, IconButton } from '@/ui/button';
import { Loaded, Skeleton } from '@/ui/loaded';
import { useOrg } from '../org/org-context';
import { useLabels } from '../projects/queries';
import { StatusIcon } from '../tasks/bits';
import { toBoardQuery, type TaskFilters } from '../tasks/filters';
import { useMoveTask } from '../tasks/queries';
import { AddTask } from '../tasks/task-links';
import { useOpenTask } from '../tasks/use-filters';
import { Card, MoveMenu } from './card';
import { useCollapsed } from './columns-store';
import { findTask, moveTo, placeOf, taskAfter } from './move';

interface BoardProps {
  projectId: string;
  filters: TaskFilters;
  mayMove: boolean;
  mayAdd: boolean;
}

/** How many tasks a column shows at first, and at most. Whoever needs more is better served by a list. */
const few = 50;
const many = 100;

export function Board({ projectId, filters, mayMove, mayAdd }: BoardProps) {
  const api = useApi();
  const { orgId, keys } = useOrg();
  const [limit, setLimit] = useState(few);
  const query = toBoardQuery(filters);
  const queryKey = [...keys.project(projectId).board, query, limit];
  const board = useQuery({
    queryKey,
    queryFn: () =>
      ok(
        api.GET('/v1/orgs/{orgId}/projects/{projectId}/board', {
          params: { path: { orgId, projectId }, query: { ...query, limit } },
        }),
      ),
    placeholderData: keepPreviousData,
  });
  return (
    <Loaded
      query={board}
      skeleton={
        <div className="flex gap-3 px-4 sm:px-6">
          {[3, 4, 2, 3].map((rows, index) => (
            <div key={index} className="w-72 shrink-0">
              <Skeleton rows={rows} className="h-24" />
            </div>
          ))}
        </div>
      }
    >
      {(data) => (
        <Columns
          data={data}
          queryKey={queryKey}
          projectId={projectId}
          filtered={Object.values(query).some((value) => value !== undefined)}
          mayMove={mayMove}
          mayAdd={mayAdd}
          onShowMore={
            limit === few
              ? () => {
                  setLimit(many);
                }
              : null
          }
        />
      )}
    </Loaded>
  );
}

interface ColumnsProps {
  data: BoardData;
  queryKey: readonly unknown[];
  projectId: string;
  filtered: boolean;
  mayMove: boolean;
  mayAdd: boolean;
  onShowMore: (() => void) | null;
}

function Columns({ data, queryKey, projectId, filtered, mayMove, mayAdd, onShowMore }: ColumnsProps) {
  const queryClient = useQueryClient();
  const { orgId } = useOrg();
  const labels = useLabels();
  const move = useMoveTask();
  const openTask = useOpenTask();
  // While someone drags, the board is theirs. Changes by others show when they let go.
  const [dragged, setDragged] = useState<{ taskId: string; board: BoardData } | null>(null);
  const board = dragged?.board ?? data;
  const statuses = board.columns.map(({ status }) => status);
  const lifted = dragged ? findTask(dragged.board, dragged.taskId) : undefined;

  const sensors = useSensors(
    // A few pixels first, so that a click stays a click.
    useSensor(MouseSensor, { activationConstraint: { distance: 6 } }),
    // Touching and holding, so that scrolling stays scrolling.
    useSensor(TouchSensor, { activationConstraint: { delay: 220, tolerance: 8 } }),
    useSensor(KeyboardSensor, {
      coordinateGetter: sortableKeyboardCoordinates,
      // Enter opens the task, because the card is a link.
      keyboardCodes: { start: ['Space'], cancel: ['Escape'], end: ['Space', 'Enter', 'Tab'] },
    }),
  );

  const save = (next: BoardData, taskId: string) => {
    const place = placeOf(next, taskId);
    if (!place) return;
    queryClient.setQueryData(queryKey, next);
    move.mutate({ taskId, statusId: place.statusId, beforeTaskId: taskAfter(next, taskId) });
  };

  const onDragOver = ({ active, over }: DragOverEvent) => {
    if (!over || !dragged) return;
    const taskId = String(active.id);
    const target = placeOf(dragged.board, String(over.id));
    const statusId = target?.statusId ?? String(over.id);
    const column = dragged.board.columns.find(({ status }) => status.id === statusId);
    if (!column) return;
    const from = placeOf(dragged.board, taskId);
    let index = target?.index ?? column.tasks.length;
    if (!target && from?.statusId === statusId) return;
    if (target && from?.statusId !== statusId) {
      // Below the middle of a card means after it.
      const middle = over.rect.top + over.rect.height / 2;
      const top = active.rect.current.translated?.top ?? 0;
      if (top > middle) index += 1;
    }
    if (from?.statusId === statusId && from.index === index) return;
    setDragged({ taskId, board: moveTo(dragged.board, taskId, statusId, index) });
  };

  const words = (taskId: string | number) => findTask(board, String(taskId))?.key ?? 'The task';
  const announcements: Announcements = {
    onDragStart: ({ active }) => `Picked up ${words(active.id)}.`,
    onDragOver: ({ active }) => {
      const place = dragged && placeOf(dragged.board, String(active.id));
      const column = board.columns.find(({ status }) => status.id === place?.statusId);
      return place && column
        ? `${words(active.id)} is in ${column.status.name}, place ${place.index + 1} of ${column.tasks.length}.`
        : undefined;
    },
    onDragEnd: ({ active }) => `${words(active.id)} was dropped.`,
    onDragCancel: ({ active }) => `${words(active.id)} stays where it was.`,
  };

  return (
    <DndContext
      id="board"
      sensors={sensors}
      collisionDetection={closestCorners}
      accessibility={{
        announcements,
        screenReaderInstructions: {
          draggable:
            'To move this task, press the space bar, use the arrow keys, and press the space bar again. Escape cancels. The Move button offers every column by name.',
        },
      }}
      onDragStart={({ active }) => {
        setDragged({ taskId: String(active.id), board: data });
      }}
      onDragOver={onDragOver}
      onDragCancel={() => {
        setDragged(null);
      }}
      onDragEnd={() => {
        if (!dragged) return;
        setDragged(null);
        const before = placeOf(data, dragged.taskId);
        const after = placeOf(dragged.board, dragged.taskId);
        if (before?.statusId !== after?.statusId || before?.index !== after?.index) {
          save(dragged.board, dragged.taskId);
        }
      }}
    >
      <div
        role="region"
        aria-label="Board"
        tabIndex={0}
        className="flex min-h-0 flex-1 items-start gap-3 overflow-x-auto px-4 pb-4 -outline-offset-2 sm:px-6"
      >
        {board.columns.map((column) => (
          <Column
            key={column.status.id}
            column={column}
            projectId={projectId}
            statuses={statuses}
            labels={labels.data}
            keyOf={(taskId) => findTask(board, taskId)?.key}
            filtered={filtered}
            mayMove={mayMove}
            mayAdd={mayAdd}
            openTaskId={openTask.taskId}
            onOpen={openTask.open}
            onMove={(taskId, statusId) => {
              const end = board.columns.find(({ status }) => status.id === statusId)?.tasks.length ?? 0;
              save(moveTo(board, taskId, statusId, end), taskId);
            }}
            onShowMore={onShowMore}
          />
        ))}
      </div>
      <DragOverlay dropAnimation={null}>
        {lifted ? (
          <Card task={lifted} href={`/orgs/${orgId}/tasks/${lifted.id}`} labels={labels.data} lifted />
        ) : null}
      </DragOverlay>
    </DndContext>
  );
}

interface ColumnProps {
  column: BoardData['columns'][number];
  projectId: string;
  statuses: WorkflowStatus[];
  labels: Label[] | undefined;
  /** The key of a task that is on the board. */
  keyOf: (taskId: string) => string | undefined;
  filtered: boolean;
  mayMove: boolean;
  mayAdd: boolean;
  openTaskId: string | null;
  onOpen: (taskId: string) => void;
  onMove: (taskId: string, statusId: string) => void;
  onShowMore: (() => void) | null;
}

function Column(props: ColumnProps) {
  const {
    column,
    projectId,
    statuses,
    labels,
    keyOf,
    filtered,
    mayMove,
    mayAdd,
    openTaskId,
    onOpen,
    onMove,
    onShowMore,
  } = props;
  const { status, total, tasks, nextCursor } = column;
  const { orgId } = useOrg();
  const collapsed = useCollapsed((state) => state.ids.includes(status.id));
  const toggle = useCollapsed((state) => state.toggle);
  const { setNodeRef } = useDroppable({ id: status.id, disabled: !mayMove });
  // With a filter on, the number says nothing about how full the column is.
  const limit = filtered ? null : status.wipLimit;
  const over = limit !== null && total > limit;
  const count = (
    <span
      className={clsx(
        'inline-flex h-5 min-w-5 items-center justify-center rounded-sm px-1.5 text-xs font-semibold',
        over ? 'bg-warn-wash text-warn' : 'bg-line/70 text-ink-soft',
      )}
    >
      {formatNumber(total)}
      {limit === null ? null : `/${limit}`}
      {over ? <span className="sr-only">, more than the team wants here</span> : null}
    </span>
  );

  if (collapsed) {
    return (
      <section
        ref={setNodeRef}
        aria-label={status.name}
        className="grid w-11 shrink-0 justify-items-center gap-2 rounded-lg bg-sunken py-2"
      >
        <IconButton
          label={`Unfold ${status.name}`}
          onClick={() => {
            toggle(status.id);
          }}
        >
          <ChevronsLeftRight />
        </IconButton>
        {count}
        <h2 className="max-h-60 truncate font-medium [writing-mode:vertical-rl]">{status.name}</h2>
      </section>
    );
  }
  return (
    <section
      ref={setNodeRef}
      aria-label={status.name}
      className="group/column flex max-h-full w-71 shrink-0 flex-col rounded-lg bg-sunken"
    >
      <header className="flex items-center gap-2 py-2 pr-1.5 pl-3">
        <StatusIcon category={status.category} />
        <h2 className="truncate text-[0.8125rem] font-semibold">{status.name}</h2>
        {count}
        <IconButton
          label={`Fold ${status.name}`}
          className="ml-auto opacity-0 transition-opacity group-focus-within/column:opacity-100 group-hover/column:opacity-100 pointer-coarse:opacity-100"
          onClick={() => {
            toggle(status.id);
          }}
        >
          <ChevronsRightLeft />
        </IconButton>
      </header>
      <div className="grid min-h-0 flex-1 content-start gap-2 overflow-y-auto px-2 pb-2">
        <SortableContext items={tasks.map(({ id }) => id)} strategy={verticalListSortingStrategy}>
          <ul className="grid gap-2">
            {tasks.map((task) => (
              <SortableCard
                key={task.id}
                task={task}
                href={`/orgs/${orgId}/tasks/${task.id}`}
                labels={labels}
                parentKey={task.parentId ? keyOf(task.parentId) : undefined}
                statuses={statuses}
                open={task.id === openTaskId}
                mayMove={mayMove}
                onOpen={onOpen}
                onMove={onMove}
              />
            ))}
          </ul>
        </SortableContext>
        {nextCursor === null ? null : onShowMore ? (
          <Button size="sm" look="quiet" className="justify-self-start" onClick={onShowMore}>
            Show more of {formatNumber(total)}
          </Button>
        ) : (
          <Link
            href={`/orgs/${orgId}/projects/${projectId}/list?statusId=${status.id}&state=all`}
            className="px-2.5 py-1.5 text-ink-soft hover:underline"
          >
            See all {formatNumber(total)} in the list
          </Link>
        )}
        {mayAdd ? <AddTask projectId={projectId} statusId={status.id} label="Add a task" /> : null}
      </div>
    </section>
  );
}

interface SortableCardProps {
  task: Task;
  href: string;
  labels: Label[] | undefined;
  parentKey: string | undefined;
  statuses: WorkflowStatus[];
  open: boolean;
  mayMove: boolean;
  onOpen: (taskId: string) => void;
  onMove: (taskId: string, statusId: string) => void;
}

function SortableCard({
  task,
  href,
  labels,
  parentKey,
  statuses,
  open,
  mayMove,
  onOpen,
  onMove,
}: SortableCardProps) {
  const { attributes, listeners, setNodeRef, transform, transition, isDragging } = useSortable({
    id: task.id,
    disabled: !mayMove,
  });
  return (
    <li
      ref={setNodeRef}
      style={{ transform: CSS.Translate.toString(transform), transition }}
      // Cards out of sight cost nothing to draw. The height is a guess until each was seen once.
      className={clsx(
        'rounded-md [contain-intrinsic-size:auto_6rem] [content-visibility:auto]',
        isDragging && 'opacity-40',
      )}
      {...(mayMove ? { ...listeners, 'aria-describedby': attributes['aria-describedby'] } : {})}
    >
      <Card
        task={task}
        href={href}
        labels={labels}
        parentKey={parentKey}
        open={open}
        onOpen={() => {
          onOpen(task.id);
        }}
        menu={
          mayMove ? (
            <MoveMenu
              task={task}
              statuses={statuses}
              onMove={(statusId) => {
                onMove(task.id, statusId);
              }}
            />
          ) : null
        }
      />
    </li>
  );
}
