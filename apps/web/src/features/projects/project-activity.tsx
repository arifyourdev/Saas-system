'use client';

import type { ProjectActivity } from '@saas/contracts';
import { Cog, Sparkles } from 'lucide-react';

import { ok } from '@/api/client';
import { useList } from '@/api/use-list';
import { Avatar } from '@/ui/avatar';
import { Loaded, More, Skeleton } from '@/ui/loaded';
import { useOrg } from '../org/org-context';
import { ActivityText } from '../tasks/task-activity';
import { useOpenTask } from '../tasks/use-filters';

export function ProjectActivityList({ projectId }: { projectId: string }) {
  const { orgId, keys } = useOrg();
  const { open } = useOpenTask();
  const activity = useList(keys.project(projectId).activity, (api, cursor) =>
    ok(
      api.GET('/v1/orgs/{orgId}/projects/{projectId}/activity', {
        params: { path: { orgId, projectId }, query: { cursor, limit: 8 } },
      }),
    ),
  );
  return (
    <div>
      <Loaded query={activity} skeleton={<Skeleton rows={5} className="h-10" />}>
        {(list) => (
          <ol aria-label="Recent activity" className="grid gap-4">
            {list.map((entry) => (
              <li key={entry.id} className="flex gap-3">
                <Actor entry={entry} />
                <div className="grid min-w-0 gap-0.5">
                  <p className="text-pretty text-ink-soft">
                    <ActivityText entry={entry} projectId={projectId} near={list.map(({ task }) => task)} />
                  </p>
                  <a
                    href={`/orgs/${orgId}/tasks/${entry.task.id}`}
                    className="flex min-w-0 gap-1.5 rounded-sm text-[0.8125rem] hover:underline"
                    onClick={(event) => {
                      if (event.ctrlKey || event.metaKey || event.shiftKey) return;
                      event.preventDefault();
                      open(entry.task.id);
                    }}
                  >
                    <span className="shrink-0 font-medium text-ink-soft">{entry.task.key}</span>
                    <span className="truncate text-brand-ink">{entry.task.title}</span>
                  </a>
                </div>
              </li>
            ))}
          </ol>
        )}
      </Loaded>
      <More query={activity} label="Show earlier" />
    </div>
  );
}

function Actor({ entry: { actor, actorType } }: { entry: ProjectActivity }) {
  if (actor) return <Avatar person={actor} size="md" />;
  const Icon = actorType === 'ai' ? Sparkles : Cog;
  return (
    <span
      aria-hidden
      className="grid size-8 shrink-0 place-items-center rounded-full bg-brand-wash text-brand-ink"
    >
      <Icon className="size-4" />
    </span>
  );
}
