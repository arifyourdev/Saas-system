'use client';

import type { TaskDetail } from '@saas/contracts';
import { Tabs } from '@base-ui/react/tabs';
import { Eye, EyeOff, Link2, MoreHorizontal, OctagonAlert, Trash2 } from 'lucide-react';
import Link from 'next/link';
import type { ReactNode } from 'react';

import { ok } from '@/api/client';
import { useAction } from '@/api/use-action';
import { plural } from '@/lib/format';
import { useServices } from '@/services';
import { Button, IconButton } from '@/ui/button';
import { Confirm, useOpen } from '@/ui/dialog';
import { Loaded, Skeleton } from '@/ui/loaded';
import { Menu, MenuItem } from '@/ui/menu';
import { Notice } from '@/ui/notice';
import { Tile } from '@/ui/tile';
import { useOrg } from '../org/org-context';
import { mayIn } from '../projects/may';
import { useProject } from '../projects/queries';
import { useTaskCache } from './cache';
import { useTask } from './queries';
import { TaskActivityList } from './task-activity';
import { TaskComments } from './task-comments';
import { TaskFiles } from './task-files';
import { Dependencies, Subtasks } from './task-links';
import { TaskKey } from './bits';
import { TaskProperties } from './task-properties';
import { TaskDescription, TaskTitle } from './task-text';

interface TaskViewProps {
  taskId: string;
  /** Beside a list the page has its own main heading. */
  heading?: 'h1' | 'h2';
  /** Buttons of whatever is around it. */
  controls?: ReactNode;
  onGone: (task: TaskDetail) => void;
}

export function TaskView({ taskId, heading = 'h1', controls, onGone }: TaskViewProps) {
  const query = useTask(taskId);
  return (
    <Loaded
      query={query}
      skeleton={
        <div className="grid gap-6">
          <Skeleton className="h-8" />
          <Skeleton rows={6} className="h-6" />
        </div>
      }
    >
      {(task) => <Content key={task.id} task={task} heading={heading} controls={controls} onGone={onGone} />}
    </Loaded>
  );
}

function Content({ task, heading, controls, onGone }: { task: TaskDetail } & Omit<TaskViewProps, 'taskId'>) {
  const { orgId } = useOrg();
  const project = useProject(task.projectId);
  const may = mayIn(project.data);
  const fixed = !may('task.update');
  const parent = useTask(task.parentId ?? task.id);
  return (
    <article className="@container grid gap-5" aria-label={`${task.key} ${task.title}`}>
      <header className="grid gap-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <nav
            aria-label="Where this task belongs"
            className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-[0.8125rem] text-ink-soft"
          >
            <Link
              href={`/orgs/${orgId}/projects/${task.projectId}`}
              className="flex min-w-0 items-center gap-2 rounded-sm hover:underline"
            >
              {project.data ? <Tile id={project.data.id} text={project.data.key} size="xs" /> : null}
              <span className="truncate">{project.data?.name ?? 'Project'}</span>
            </Link>
            {task.parentId && parent.data ? (
              <>
                <span aria-hidden>/</span>
                <Link
                  href={`/orgs/${orgId}/tasks/${task.parentId}`}
                  className="max-w-60 truncate rounded-sm hover:underline"
                >
                  {parent.data.key} {parent.data.title}
                </Link>
              </>
            ) : null}
            <span aria-hidden>/</span>
            <TaskKey task={task} />
          </nav>
          <div className="flex items-center gap-1">
            <Actions task={task} mayDelete={may('task.delete')} onGone={onGone} />
            {controls}
          </div>
        </div>
        <TaskTitle task={task} fixed={fixed} level={heading} />
        {project.data?.archivedAt ? (
          <Notice>This project is archived. Its tasks can be read but not changed.</Notice>
        ) : null}
        {task.openBlockers > 0 ? (
          <p className="flex w-fit items-center gap-2 rounded-md bg-warn-wash px-2.5 py-1.5 font-medium text-warn">
            <OctagonAlert aria-hidden className="size-4" />
            Waits for {plural(task.openBlockers, 'other task')}
          </p>
        ) : null}
      </header>
      <div className="grid gap-6 @3xl:grid-cols-[minmax(0,1fr)_20rem] @3xl:gap-10">
        <div className="@3xl:order-last">
          <TaskProperties task={task} may={may} />
        </div>
        <div className="grid min-w-0 content-start gap-7">
          <section className="grid gap-2">
            <h2 className="font-semibold">Description</h2>
            <TaskDescription task={task} fixed={fixed} />
          </section>
          {task.parentId === null ? <Subtasks task={task} mayAdd={may('task.create')} /> : null}
          <Dependencies task={task} fixed={fixed} />
          <TaskFiles task={task} mayAdd={may('attachment.create')} mayModerate={may('comment.moderate')} />
          <Tabs.Root defaultValue="comments" className="grid gap-4">
            <Tabs.List className="flex gap-1 border-b border-line">
              {[
                ['comments', 'Comments'],
                ['activity', 'Activity'],
              ].map(([value, name]) => (
                <Tabs.Tab
                  key={value}
                  value={value}
                  className="-mb-px border-b-2 border-transparent px-2.5 py-2 font-medium text-ink-soft hover:text-ink data-active:border-brand-ink data-active:text-brand-ink"
                >
                  {name}
                </Tabs.Tab>
              ))}
            </Tabs.List>
            <Tabs.Panel value="comments">
              <TaskComments taskId={task.id} may={may} />
            </Tabs.Panel>
            <Tabs.Panel value="activity">
              <TaskActivityList task={task} />
            </Tabs.Panel>
          </Tabs.Root>
        </div>
      </div>
    </article>
  );
}

function Actions({
  task,
  mayDelete,
  onGone,
}: {
  task: TaskDetail;
  mayDelete: boolean;
  onGone: (task: TaskDetail) => void;
}) {
  const { orgId } = useOrg();
  const { toasts } = useServices();
  const { show, recount } = useTaskCache();
  const removing = useOpen();
  const params = { path: { orgId, taskId: task.id } };
  const watch = useAction({
    run: (api, on: boolean) =>
      on
        ? ok(api.PUT('/v1/orgs/{orgId}/tasks/{taskId}/watch', { params }))
        : ok(api.DELETE('/v1/orgs/{orgId}/tasks/{taskId}/watch', { params })),
    onDone: (_, watching) => {
      show({ ...task, watching });
    },
  });
  const remove = useAction({
    run: (api) => ok(api.DELETE('/v1/orgs/{orgId}/tasks/{taskId}', { params })),
    done: `${task.key} is deleted`,
    onDone: () => {
      onGone(task);
      recount(task.projectId);
    },
  });
  return (
    <>
      <Button
        size="sm"
        look="quiet"
        pending={watch.isPending}
        aria-pressed={task.watching}
        title={task.watching ? 'You hear about changes to this task' : 'Hear about changes to this task'}
        onClick={() => {
          watch.mutate(!task.watching);
        }}
      >
        {watch.isPending ? null : task.watching ? <Eye aria-hidden /> : <EyeOff aria-hidden />}
        {task.watching ? 'Watching' : 'Watch'}
      </Button>
      <Menu
        trigger={
          <IconButton label="More actions">
            <MoreHorizontal />
          </IconButton>
        }
      >
        <MenuItem
          onClick={() => {
            navigator.clipboard.writeText(`${window.location.origin}/orgs/${orgId}/tasks/${task.id}`).then(
              () => {
                toasts.good('Link copied');
              },
              () => {
                toasts.bad('Your browser did not allow copying. Take the link from the address bar.');
              },
            );
          }}
        >
          <Link2 aria-hidden />
          Copy link
        </MenuItem>
        {mayDelete ? (
          <MenuItem danger onClick={removing.show}>
            <Trash2 aria-hidden />
            Delete task
          </MenuItem>
        ) : null}
      </Menu>
      <Confirm
        {...removing}
        title={`Delete ${task.key}?`}
        confirmLabel="Delete task"
        danger
        pending={remove.isPending}
        onConfirm={() => {
          remove.mutate();
        }}
      >
        <p>
          <strong className="wrap-anywhere">{task.title}</strong>
          {task.subtasks.total > 0
            ? ` and its ${plural(task.subtasks.total, 'subtask')} will be gone for everyone, with all comments and files.`
            : ' will be gone for everyone, with its comments and files.'}
        </p>
      </Confirm>
    </>
  );
}
