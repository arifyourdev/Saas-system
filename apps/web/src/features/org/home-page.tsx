'use client';

import type { Notification, Project } from '@saas/contracts';
import { useQuery } from '@tanstack/react-query';
import { Sparkles } from 'lucide-react';
import Link from 'next/link';

import { ok } from '@/api/client';
import { formatLongDay } from '@/lib/format';
import { useApi } from '@/services';
import { Badge } from '@/ui/badge';
import { Button, ButtonLink } from '@/ui/button';
import { Card } from '@/ui/card';
import { Empty, Loaded } from '@/ui/loaded';
import { Page } from '@/ui/page';
import { Tile } from '@/ui/tile';
import { useCanAsk, useStart } from '../assistant/queries';
import { textLink } from '../auth/text-link';
import { NotificationEntry } from '../notifications/notifications-page';
import { projectStatusLook } from '../projects/project-status';
import { TaskPanel } from '../tasks/task-panel';
import { MyTasks } from './my-tasks';
import { useOrg } from './org-context';

/** What someone needs in the morning: what is late, what is theirs, what is new, and their projects. */
export function HomePage() {
  const { orgId, me } = useOrg();
  const canAsk = useCanAsk();
  const next = useStart();
  const base = `/orgs/${orgId}`;
  return (
    <Page
      title={`Hello, ${me.displayName.split(' ')[0] ?? ''}`}
      description={formatLongDay(new Date())}
      actions={
        canAsk ? (
          <Button
            pending={next.isPending}
            onClick={() => {
              next.mutate({ feature: 'next_actions' });
            }}
          >
            <Sparkles aria-hidden />
            What should I do next?
          </Button>
        ) : null
      }
    >
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,5fr)_minmax(0,3fr)]">
        <Card title="Your tasks" actions={<SeeAll href={`${base}/tasks?assignee=me`} what="your tasks" />}>
          <MyTasks />
        </Card>
        <div className="grid min-w-0 gap-4">
          <Card title="Your projects" actions={<SeeAll href={`${base}/projects`} what="projects" />}>
            <MyProjects />
          </Card>
          <Card title="News" actions={<SeeAll href={`${base}/notifications`} what="notifications" />}>
            <News />
          </Card>
        </div>
      </div>
      <TaskPanel />
    </Page>
  );
}

function SeeAll({ href, what }: { href: string; what: string }) {
  return (
    <Link href={href} className={textLink}>
      See all <span className="sr-only">{what}</span>
    </Link>
  );
}

function MyProjects() {
  const { orgId, keys } = useOrg();
  const api = useApi();
  const projects = useQuery({
    // The same as in the sidebar, so it is read once.
    queryKey: [...keys.projects, { mine: true, for: 'sidebar' }],
    queryFn: () =>
      ok(
        api.GET('/v1/orgs/{orgId}/projects', {
          params: { path: { orgId }, query: { mine: 'true', limit: 20 } },
        }),
      ),
  });
  const active = (list: Project[]) =>
    list.filter(({ status }) => status !== 'completed' && status !== 'cancelled').slice(0, 6);
  return (
    <Loaded query={projects}>
      {({ data }) =>
        data.length === 0 ? (
          <Empty
            title="You are not in a project yet"
            action={<ButtonLink href={`/orgs/${orgId}/projects`}>Go to projects</ButtonLink>}
          >
            Open one that everyone can see, or start your own.
          </Empty>
        ) : (
          <ul aria-label="Your projects" className="-mx-2 grid gap-0.5">
            {active(data).map(({ id, key, name, status }) => (
              <li key={id}>
                <Link
                  href={`/orgs/${orgId}/projects/${id}`}
                  className="flex min-h-13 items-center gap-3 rounded-md px-2 py-1.5 hover:bg-hover"
                >
                  <Tile id={id} text={key} size="md" />
                  <span className="grid min-w-0 flex-1">
                    <span className="truncate font-medium">{name}</span>
                    <span className="text-xs text-ink-soft">{key}</span>
                  </span>
                  <Badge tone={projectStatusLook[status].tone}>{projectStatusLook[status].name}</Badge>
                </Link>
              </li>
            ))}
          </ul>
        )
      }
    </Loaded>
  );
}

function News() {
  const { orgId, keys } = useOrg();
  const api = useApi();
  const news = useQuery({
    queryKey: [...keys.notifications, { newest: 4 }],
    queryFn: async (): Promise<Notification[]> =>
      (
        await ok(
          api.GET('/v1/orgs/{orgId}/notifications', { params: { path: { orgId }, query: { limit: 4 } } }),
        )
      ).data,
  });
  return (
    <Loaded query={news}>
      {(list) =>
        list.length === 0 ? (
          <p className="text-pretty text-ink-soft">
            Nothing yet. You hear about tasks you are given and comments that name you.
          </p>
        ) : (
          <ul aria-label="News" className="-mx-2 grid gap-0.5 *:rounded-md">
            {list.map((item) => (
              <NotificationEntry key={item.id} item={item} />
            ))}
          </ul>
        )
      }
    </Loaded>
  );
}
