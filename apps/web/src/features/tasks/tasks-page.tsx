'use client';

import { useQuery } from '@tanstack/react-query';
import { Sparkles } from 'lucide-react';

import { ok } from '@/api/client';
import { useApi } from '@/services';
import { Button } from '@/ui/button';
import { Page } from '@/ui/page';
import { Picker } from '@/ui/picker';
import { Tile } from '@/ui/tile';
import { useCanAsk, useStart } from '../assistant/queries';
import { useOrg } from '../org/org-context';
import { FilterBar } from './filter-bar';
import { ListControls } from './list-controls';
import { NoTasks, TaskList } from './task-list';
import { TaskPanel } from './task-panel';
import { useFilters, useOpenTask } from './use-filters';

export function TasksPage() {
  const { filters } = useFilters();
  const { taskId, open } = useOpenTask();
  const { state: _state, sort: _sort, ...narrowing } = filters;
  return (
    <Page
      title={filters.q ? 'Search' : 'Tasks'}
      description={
        filters.q ? (
          <>
            Results for <strong className="text-ink">{filters.q}</strong>, the best matches first.
          </>
        ) : (
          'From every project that you can see.'
        )
      }
      actions={filters.q ? <AskInstead question={filters.q} projectId={filters.projectId} /> : null}
    >
      <div className="grid gap-4">
        <FilterBar>
          <ProjectFilter />
          <ListControls />
        </FilterBar>
        <TaskList
          label="Tasks"
          filters={filters}
          openTaskId={taskId}
          onOpen={open}
          empty={
            <NoTasks filtered={Object.keys(narrowing).length > 0}>
              Tasks are created inside a project. Add one with Create.
            </NoTasks>
          }
        />
      </div>
      <TaskPanel />
    </Page>
  );
}

/** For a question in words, where matching letters is not enough. */
function AskInstead({ question, projectId }: { question: string; projectId: string | undefined }) {
  const canAsk = useCanAsk();
  const ask = useStart();
  if (!canAsk) return null;
  return (
    <Button
      pending={ask.isPending}
      onClick={() => {
        ask.mutate({ feature: 'search', text: question, ...(projectId && { projectId }) });
      }}
    >
      <Sparkles aria-hidden />
      Ask the assistant
    </Button>
  );
}

const any = 'any';

function ProjectFilter() {
  const api = useApi();
  const { orgId, keys } = useOrg();
  const { filters, change } = useFilters();
  const projects = useQuery({
    queryKey: [...keys.projects, { for: 'filter' }],
    queryFn: () =>
      ok(api.GET('/v1/orgs/{orgId}/projects', { params: { path: { orgId }, query: { limit: 100 } } })),
  });
  const { projectId } = filters;
  const list = projects.data?.data ?? [];
  return (
    <Picker
      label="Project"
      look="filter"
      searchable
      active={projectId !== undefined}
      value={projectId ?? any}
      options={[
        { value: any, label: 'Any project' },
        ...list.map(({ id, name, key }) => ({
          value: id,
          label: name,
          mark: <Tile id={id} text={key} />,
        })),
      ]}
      onChange={(value) => {
        change({ projectId: value === any ? null : value });
      }}
    >
      <span className="truncate">
        {projectId ? (list.find(({ id }) => id === projectId)?.name ?? 'One project') : 'Project'}
      </span>
    </Picker>
  );
}
