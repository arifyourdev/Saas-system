'use client';

import type { ProjectDetail, ProjectPermission } from '@saas/contracts';
import { ArchiveRestore, Lock, Plus } from 'lucide-react';
import { usePathname } from 'next/navigation';
import { createContext, use, type ReactNode } from 'react';

import { ifVersion, ok } from '@/api/client';
import { useAction } from '@/api/use-action';
import { Badge } from '@/ui/badge';
import { Button } from '@/ui/button';
import { useOpen } from '@/ui/dialog';
import { Loaded, Skeleton } from '@/ui/loaded';
import { Notice } from '@/ui/notice';
import { LinkTabs } from '@/ui/tabs';
import { Title } from '@/ui/title';
import { ProjectAssistant } from '../assistant/project-assistant';
import { NewTaskDialog } from '../tasks/new-task-dialog';
import { TaskPanel } from '../tasks/task-panel';
import { useOpenTask } from '../tasks/use-filters';
import { useOrg } from '../org/org-context';
import { mayIn } from './may';
import { PresenceList, useLook } from './presence';
import { projectStatusLook } from './project-status';
import { useProject } from './queries';

interface ProjectState {
  project: ProjectDetail;
  may: (permission: ProjectPermission) => boolean;
}
const ProjectContext = createContext<ProjectState | null>(null);

export function useProjectState(): ProjectState {
  const state = use(ProjectContext);
  if (!state) throw new Error('Used outside of a project');
  return state;
}

export function ProjectShell({ projectId, children }: { projectId: string; children: ReactNode }) {
  const query = useProject(projectId);
  return (
    <Loaded
      query={query}
      skeleton={
        <div className="grid gap-6 p-6">
          <Title />
          <Skeleton className="h-8" />
          <Skeleton rows={5} />
        </div>
      }
    >
      {(project) => (
        <ProjectContext value={{ project, may: mayIn(project) }}>
          <Shell project={project}>{children}</Shell>
        </ProjectContext>
      )}
    </Loaded>
  );
}

function Shell({ project, children }: { project: ProjectDetail; children: ReactNode }) {
  const { orgId } = useOrg();
  const { may } = useProjectState();
  const { taskId } = useOpenTask();
  const path = usePathname();
  const creating = useOpen();
  useLook(project.id, taskId);
  const base = `/orgs/${orgId}/projects/${project.id}`;
  const status = projectStatusLook[project.status];
  // The board fills the screen and scrolls inside, so that the names of the columns stay in sight.
  const fills = path === `${base}/board`;
  return (
    <div className={fills ? 'flex h-[calc(100dvh-3.25rem)] flex-col' : undefined}>
      <Title text={project.name} />
      <div className="shrink-0 border-b border-line bg-panel px-4 pt-4 sm:px-6">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2 pb-2">
          <h1 className="min-w-0 truncate text-lg font-semibold tracking-tight">{project.name}</h1>
          <Badge tone={status.tone}>{status.name}</Badge>
          {project.visibility === 'private' ? (
            <Badge>
              <Lock aria-hidden className="size-3" />
              Private
            </Badge>
          ) : null}
          <div className="ml-auto flex items-center gap-3">
            <PresenceList projectId={project.id} />
            <ProjectAssistant projectId={project.id} may={may} />
            {may('task.create') ? (
              <Button size="sm" look="primary" onClick={creating.show}>
                <Plus aria-hidden />
                New task
              </Button>
            ) : null}
          </div>
        </div>
        <LinkTabs
          label="Project"
          tabs={[
            { href: `${base}/board`, label: 'Board' },
            { href: `${base}/list`, label: 'List' },
            { href: `${base}/milestones`, label: 'Milestones' },
            { href: `${base}/people`, label: 'People' },
            { href: `${base}/settings`, label: 'Settings' },
          ]}
        />
      </div>
      {project.archivedAt ? <Archived project={project} mayRestore={may('project.update')} /> : null}
      {children}
      <NewTaskDialog {...creating} projectId={project.id} />
      <TaskPanel />
    </div>
  );
}

function Archived({ project, mayRestore }: { project: ProjectDetail; mayRestore: boolean }) {
  const { orgId, keys } = useOrg();
  const restore = useAction({
    run: (api) =>
      ok(
        api.PATCH('/v1/orgs/{orgId}/projects/{projectId}', {
          params: { path: { orgId, projectId: project.id }, header: ifVersion(project.version) },
          body: { archived: false },
        }),
      ),
    stale: [keys.project(project.id).detail, keys.projects],
    done: 'The project is active again',
  });
  return (
    <div className="px-4 pt-4 sm:px-6">
      <Notice
        action={
          mayRestore ? (
            <Button
              size="sm"
              pending={restore.isPending}
              onClick={() => {
                restore.mutate();
              }}
            >
              <ArchiveRestore aria-hidden />
              Restore
            </Button>
          ) : null
        }
      >
        This project is archived. It can be read but not changed.
      </Notice>
    </div>
  );
}
