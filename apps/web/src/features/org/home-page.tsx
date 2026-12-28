'use client';

import type { Project } from '@saas/contracts';
import { useQuery } from '@tanstack/react-query';
import { Bot } from 'lucide-react';
import Link from 'next/link';

import { ok } from '@/api/client';
import { useApi } from '@/services';
import { Button, ButtonLink } from '@/ui/button';
import { Empty, Loaded } from '@/ui/loaded';
import { Page, Section } from '@/ui/page';
import { useCanAsk, useStart } from '../assistant/queries';
import { textLink } from '../auth/text-link';
import { ProjectCard } from '../projects/projects-page';
import { TaskList } from '../tasks/task-list';
import { TaskPanel } from '../tasks/task-panel';
import { useOpenTask } from '../tasks/use-filters';
import { useOrg } from './org-context';

/** What someone needs in the morning: what is late, what is theirs, and their projects. */
export function HomePage() {
  const { orgId, me, keys } = useOrg();
  const api = useApi();
  const { taskId, open } = useOpenTask();
  const canAsk = useCanAsk();
  const next = useStart();
  const base = `/orgs/${orgId}`;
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
    list.filter(({ status }) => status !== 'completed' && status !== 'cancelled');
  return (
    <Page
      title={`Hello, ${me.displayName.split(' ')[0] ?? ''}`}
      actions={
        canAsk ? (
          <Button
            pending={next.isPending}
            onClick={() => {
              next.mutate({ feature: 'next_actions' });
            }}
          >
            <Bot aria-hidden />
            What should I do next?
          </Button>
        ) : null
      }
    >
      <Section
        title="Your tasks"
        actions={
          <Link href={`${base}/tasks?assignee=me`} className={textLink}>
            See all
          </Link>
        }
      >
        <TaskList
          label="Your tasks by due date"
          filters={{ assignee: 'me', sort: 'due' }}
          limit={8}
          openTaskId={taskId}
          onOpen={open}
          empty={
            <Empty title="Nothing with a date is waiting for you">
              <Link href={`${base}/tasks?assignee=me`} className={textLink}>
                See your tasks without a date
              </Link>
            </Empty>
          }
        />
      </Section>
      <Section
        title="Your projects"
        actions={
          <Link href={`${base}/projects`} className={textLink}>
            See all
          </Link>
        }
      >
        <Loaded query={projects}>
          {({ data }) =>
            data.length === 0 ? (
              <Empty
                title="You are not in a project yet"
                action={<ButtonLink href={`${base}/projects`}>Go to projects</ButtonLink>}
              >
                Open one that everyone can see, or start your own.
              </Empty>
            ) : (
              <ul aria-label="Your projects" className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {active(data)
                  .slice(0, 6)
                  .map((project) => (
                    <ProjectCard key={project.id} project={project} />
                  ))}
              </ul>
            )
          }
        </Loaded>
      </Section>
      <TaskPanel />
    </Page>
  );
}
