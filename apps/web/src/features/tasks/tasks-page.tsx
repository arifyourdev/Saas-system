'use client';

import { useQuery } from '@tanstack/react-query';

import { ok } from '@/api/client';
import { useApi } from '@/services';
import { Page } from '@/ui/page';
import { Picker } from '@/ui/picker';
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
              Tasks are created inside a project. Open one and choose New task.
            </NoTasks>
          }
        />
      </div>
      <TaskPanel />
    </Page>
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
      value={projectId ?? any}
      options={[
        { value: any, label: 'Any project' },
        ...list.map(({ id, name, key }) => ({ value: id, label: name, hint: key })),
      ]}
      onChange={(value) => {
        change({ projectId: value === any ? null : value });
      }}
    >
      <span className={projectId ? 'truncate font-medium' : ''}>
        {projectId ? (list.find(({ id }) => id === projectId)?.name ?? 'One project') : 'Project'}
      </span>
    </Picker>
  );
}
