'use client';

import type { LinkedTask, TaskDetail } from '@saas/contracts';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { CircleCheck, Circle, Plus, X } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';

import { ok } from '@/api/client';
import { useAction } from '@/api/use-action';
import { useList } from '@/api/use-list';
import { useDebounced } from '@/lib/use-debounced';
import { useApi } from '@/services';
import { Avatar } from '@/ui/avatar';
import { Button, IconButton } from '@/ui/button';
import { Loaded, More, Skeleton } from '@/ui/loaded';
import { ProgressBar } from '@/ui/meter';
import { Picker } from '@/ui/picker';
import { useOrg } from '../org/org-context';
import { StatusChip, TaskKey } from './bits';
import { useTaskCache } from './cache';

export function Subtasks({ task, mayAdd }: { task: TaskDetail; mayAdd: boolean }) {
  const { orgId, keys } = useOrg();
  const { total, closed } = task.subtasks;
  const subtasks = useList(
    [...keys.tasks, { parentId: task.id }],
    (api, cursor) =>
      ok(
        api.GET('/v1/orgs/{orgId}/tasks', {
          params: { path: { orgId }, query: { parentId: task.id, cursor, limit: 50 } },
        }),
      ),
    { enabled: total > 0 },
  );
  if (total === 0 && !mayAdd) return null;
  return (
    <section className="grid gap-2">
      <div className="flex items-center gap-4">
        <h2 className="shrink-0 font-semibold">Subtasks</h2>
        {total > 0 ? (
          <>
            <div className="max-w-48 min-w-0 flex-1">
              <ProgressBar value={closed} max={total} label="Finished subtasks" />
            </div>
            <span className="text-[0.8125rem] text-ink-soft">{`${closed} of ${total} done`}</span>
          </>
        ) : null}
      </div>
      {total > 0 ? (
        <Loaded query={subtasks} skeleton={<Skeleton rows={Math.min(total, 5)} />}>
          {(list) => (
            <ul className="divide-y divide-line rounded-md border border-line">
              {list.toReversed().map((subtask) => {
                const { id, title, status, assignee } = subtask;
                return (
                  <li key={id}>
                    <Link
                      href={`/orgs/${orgId}/tasks/${id}`}
                      className="flex min-h-9 items-center gap-3 px-3 -outline-offset-2 hover:bg-hover/60"
                    >
                      <TaskKey task={subtask} />
                      <span className="min-w-0 flex-1 truncate">{title}</span>
                      <StatusChip status={status} />
                      {assignee ? <Avatar person={assignee} alone /> : null}
                    </Link>
                  </li>
                );
              })}
            </ul>
          )}
        </Loaded>
      ) : null}
      <More query={subtasks} />
      {mayAdd ? <AddTask projectId={task.projectId} parentId={task.id} label="Add a subtask" /> : null}
    </section>
  );
}

interface AddTaskProps {
  projectId: string;
  parentId?: string;
  statusId?: string;
  label: string;
}

/** One line for a title. Stays open, because people rarely have just one. */
export function AddTask({ projectId, parentId, statusId, label }: AddTaskProps) {
  const { orgId, keys } = useOrg();
  const { recount } = useTaskCache();
  const [title, setTitle] = useState<string | null>(null);
  const create = useAction({
    run: (api, text: string) =>
      ok(
        api.POST('/v1/orgs/{orgId}/projects/{projectId}/tasks', {
          params: { path: { orgId, projectId } },
          body: { title: text, parentId, statusId },
        }),
      ),
    stale: parentId ? [keys.task(parentId).detail] : [],
    onDone: () => {
      recount(projectId);
      setTitle('');
    },
  });
  if (title === null) {
    return (
      <Button
        size="sm"
        look="quiet"
        className={statusId ? 'justify-self-start' : '-ml-2.5 justify-self-start'}
        onClick={() => {
          setTitle('');
        }}
      >
        <Plus aria-hidden />
        {label}
      </Button>
    );
  }
  return (
    <form
      className="grid gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (title.trim() && !create.isPending) create.mutate(title.trim());
      }}
    >
      <input
        autoFocus
        aria-label={`${label}: title`}
        placeholder="What needs to be done?"
        maxLength={300}
        className="h-9 w-full rounded-md border border-line-strong bg-panel px-3 placeholder:text-ink-soft pointer-coarse:h-11 pointer-coarse:text-base"
        value={title}
        onChange={({ target }) => {
          setTitle(target.value);
        }}
        onKeyDown={(event) => {
          if (event.key !== 'Escape') return;
          event.stopPropagation();
          setTitle(null);
        }}
      />
      <div className="flex gap-2">
        <Button type="submit" size="sm" look="primary" pending={create.isPending}>
          Add
        </Button>
        <Button
          size="sm"
          onClick={() => {
            setTitle(null);
          }}
        >
          Done
        </Button>
      </div>
    </form>
  );
}

export function Dependencies({ task, fixed }: { task: TaskDetail; fixed: boolean }) {
  const { orgId, keys } = useOrg();
  const { confirm } = useTaskCache();
  const params = (blockerId: string) => ({ path: { orgId, taskId: task.id, blockerId } });
  const stale = [keys.task(task.id).detail, keys.project(task.projectId).board];
  const add = useAction({
    run: (api, blockerId: string) =>
      ok(api.PUT('/v1/orgs/{orgId}/tasks/{taskId}/blockers/{blockerId}', { params: params(blockerId) })),
    onDone: confirm,
    stale,
  });
  const remove = useAction({
    run: (api, blockerId: string) =>
      ok(api.DELETE('/v1/orgs/{orgId}/tasks/{taskId}/blockers/{blockerId}', { params: params(blockerId) })),
    stale,
  });
  if (fixed && task.blockedBy.length === 0 && task.blocks.length === 0) return null;
  return (
    <section className="grid gap-2">
      <h2 className="font-semibold">Depends on</h2>
      <LinkedTasks
        tasks={task.blockedBy}
        onRemove={
          fixed
            ? undefined
            : (id) => {
                remove.mutate(id);
              }
        }
      />
      {fixed ? null : (
        <TaskSearch
          label="Add a task that must be done first"
          without={[task.id, ...task.blockedBy.map(({ id }) => id)]}
          onChoose={(id) => {
            add.mutate(id);
          }}
        />
      )}
      {task.blocks.length > 0 ? (
        <>
          <h3 className="mt-2 font-semibold">Waiting for this task</h3>
          <LinkedTasks tasks={task.blocks} />
        </>
      ) : null}
    </section>
  );
}

function LinkedTasks({ tasks, onRemove }: { tasks: LinkedTask[]; onRemove?: (id: string) => void }) {
  const { orgId } = useOrg();
  if (tasks.length === 0) return null;
  return (
    <ul className="divide-y divide-line rounded-md border border-line">
      {tasks.map(({ id, key, title, closed }) => (
        <li key={id} className="flex min-h-9 items-center gap-2.5 pr-1 pl-3">
          {closed ? (
            <CircleCheck aria-hidden className="size-4 shrink-0 text-good" />
          ) : (
            <Circle aria-hidden className="size-4 shrink-0 text-ink-soft" />
          )}
          <span className="sr-only">{closed ? 'Finished' : 'Not finished'}</span>
          <Link
            href={`/orgs/${orgId}/tasks/${id}`}
            className="min-w-0 flex-1 truncate rounded-sm hover:underline"
          >
            <span className="mr-2 text-xs font-medium text-ink-soft">{key}</span>
            {title}
          </Link>
          {onRemove ? (
            <IconButton
              label={`Remove ${key}`}
              onClick={() => {
                onRemove(id);
              }}
            >
              <X />
            </IconButton>
          ) : null}
        </li>
      ))}
    </ul>
  );
}

function TaskSearch({
  label,
  without,
  onChoose,
}: {
  label: string;
  without: string[];
  onChoose: (taskId: string) => void;
}) {
  const api = useApi();
  const { orgId, keys } = useOrg();
  const [text, setText] = useState('');
  const q = useDebounced(text.trim());
  const found = useQuery({
    queryKey: [...keys.tasks, 'search', q],
    queryFn: () =>
      ok(
        api.GET('/v1/orgs/{orgId}/tasks', {
          params: { path: { orgId }, query: { q, closed: 'false', limit: 20 } },
        }),
      ),
    enabled: q.length > 1,
    placeholderData: keepPreviousData,
  });
  const tasks = q.length > 1 ? (found.data?.data ?? []) : [];
  return (
    <div className="-ml-2.5 justify-self-start">
      <Picker
        label={label}
        look="plain"
        value={null}
        search={{ value: text, onChange: setText, pending: found.isFetching || text.trim() !== q }}
        options={tasks
          .filter(({ id }) => !without.includes(id))
          .map(({ id, key, title }) => ({ value: id, label: title, hint: key }))}
        onChange={onChoose}
      >
        <span className="flex items-center gap-1.5 font-medium text-ink-soft">
          <Plus aria-hidden className="size-4" />
          {label}
        </span>
      </Picker>
    </div>
  );
}
