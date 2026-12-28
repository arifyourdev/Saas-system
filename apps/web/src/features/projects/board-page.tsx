'use client';

import { Board } from '../board/board';
import { FilterBar } from '../tasks/filter-bar';
import { useFilters } from '../tasks/use-filters';
import { useProjectState } from './project-shell';

export function BoardPage() {
  const { project, may } = useProjectState();
  const { filters } = useFilters();
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-3 pt-3">
      <div className="px-4 sm:px-6">
        <FilterBar projectId={project.id} faces />
      </div>
      <Board
        projectId={project.id}
        filters={filters}
        mayMove={may('task.update')}
        mayAdd={may('task.create')}
      />
    </div>
  );
}
