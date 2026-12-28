'use client';

import { FilterBar } from '../tasks/filter-bar';
import { ListControls } from '../tasks/list-controls';
import { NoTasks, TaskList } from '../tasks/task-list';
import { useFilters, useOpenTask } from '../tasks/use-filters';
import { useProjectState } from './project-shell';

export function ListPage() {
  const { project } = useProjectState();
  const { filters } = useFilters();
  const { taskId, open } = useOpenTask();
  const { state: _state, sort: _sort, ...narrowing } = filters;
  return (
    <div className="grid gap-4 p-4 sm:p-6">
      <FilterBar projectId={project.id}>
        <ListControls />
      </FilterBar>
      <TaskList
        label={`Tasks of ${project.name}`}
        filters={{ ...filters, projectId: project.id }}
        openTaskId={taskId}
        onOpen={open}
        empty={
          <NoTasks filtered={Object.keys(narrowing).length > 0}>
            {filters.state === 'closed'
              ? 'Finished tasks show up here.'
              : 'Create the first one with New task.'}
          </NoTasks>
        }
      />
    </div>
  );
}
