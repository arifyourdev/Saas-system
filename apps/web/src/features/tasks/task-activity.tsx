'use client';

import type { TaskDetail } from '@saas/contracts';
import { Fragment } from 'react';

import { ok } from '@/api/client';
import { useList } from '@/api/use-list';
import { Loaded, More, Skeleton } from '@/ui/loaded';
import { Ago } from '@/ui/time';
import { useOrg } from '../org/org-context';
import { useMemberName } from '../people/people';
import { useLabels, useMilestones } from '../projects/queries';
import { describeActivity, type Part } from './activity-text';
import { useTask } from './queries';

export function TaskActivityList({ task }: { task: TaskDetail }) {
  const { orgId, keys } = useOrg();
  const activity = useList(keys.task(task.id).activity, (api, cursor) =>
    ok(
      api.GET('/v1/orgs/{orgId}/tasks/{taskId}/activity', {
        params: { path: { orgId, taskId: task.id }, query: { cursor, limit: 25 } },
      }),
    ),
  );
  return (
    <div>
      <Loaded query={activity} skeleton={<Skeleton rows={3} className="h-5" />}>
        {(list) => (
          <ol className="grid gap-2.5">
            {list.map((entry) => (
              <li key={entry.id} className="text-pretty text-ink-soft">
                <span className="font-medium text-ink">
                  {entry.actor?.displayName ?? (entry.actorType === 'ai' ? 'The assistant' : 'The system')}
                </span>{' '}
                {describeActivity(entry).map((parts, index) => (
                  <Fragment key={index}>
                    {index > 0 ? ', and ' : null}
                    {parts.map((part, place) => (
                      <Fragment key={place}>
                        {typeof part === 'string' ? part : <Named part={part} task={task} />}
                      </Fragment>
                    ))}
                  </Fragment>
                ))}
                {' · '}
                <Ago at={entry.at} />
              </li>
            ))}
          </ol>
        )}
      </Loaded>
      <More query={activity} label="Show earlier" />
    </div>
  );
}

function Named({ part, task }: { part: Exclude<Part, string>; task: TaskDetail }) {
  const labels = useLabels();
  const milestones = useMilestones(task.projectId);
  if ('person' in part) return <PersonById userId={part.person} />;
  if ('task' in part) return <TaskById taskId={part.task} task={task} />;
  const found =
    'label' in part
      ? labels.data?.find(({ id }) => id === part.label)?.name
      : milestones.data?.find(({ id }) => id === part.milestone)?.name;
  return found ? <span className="text-ink">{found}</span> : 'one that was deleted since';
}

function PersonById({ userId }: { userId: string }) {
  const name = useMemberName(userId);
  return <span className="text-ink">{name ?? 'someone'}</span>;
}

function TaskById({ taskId, task }: { taskId: string; task: TaskDetail }) {
  const near = [...task.blockedBy, ...task.blocks].find(({ id }) => id === taskId);
  return near ? <span className="text-ink">{near.key}</span> : <FarTask taskId={taskId} />;
}

function FarTask({ taskId }: { taskId: string }) {
  const { data } = useTask(taskId);
  return <span className="text-ink">{data?.key ?? 'another task'}</span>;
}
