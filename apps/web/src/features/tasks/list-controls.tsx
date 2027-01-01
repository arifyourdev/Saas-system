'use client';

import { Picker } from '@/ui/picker';
import { onlyOpen } from './filters';
import { useFilters } from './use-filters';

/** Which tasks, and in which order. The project is only needed where it is not one of the filters. */
export function ListControls({ projectId }: { projectId?: string }) {
  const { filters, change } = useFilters();
  const { state = 'open', sort = 'newest', due, q } = filters;
  const fixed = onlyOpen(projectId ? { ...filters, projectId } : filters);
  return (
    <>
      <Picker
        label="Due"
        look="filter"
        active={due !== undefined}
        value={due ?? 'any'}
        options={[
          { value: 'any', label: 'Any time' },
          { value: 'overdue', label: 'Overdue' },
          { value: 'week', label: 'In the next 7 days' },
        ]}
        onChange={(value) => {
          change({ due: value === 'overdue' || value === 'week' ? value : null });
        }}
      >
        {due === 'overdue' ? 'Overdue' : due === 'week' ? 'In the next 7 days' : 'Due'}
      </Picker>
      <Picker
        label="Open or finished"
        look="filter"
        active={state !== 'open' && !fixed}
        disabled={fixed}
        value={fixed ? 'open' : state}
        options={[
          { value: 'open', label: 'Open tasks' },
          { value: 'closed', label: 'Finished tasks' },
          { value: 'all', label: 'All tasks' },
        ]}
        onChange={(value) => {
          change({ state: value === 'closed' || value === 'all' ? value : null });
        }}
      />
      {q === undefined ? (
        <Picker
          label="Order"
          look="filter"
          disabled={due !== undefined}
          value={due ? 'due' : sort}
          options={[
            { value: 'newest', label: 'Newest first' },
            { value: 'due', label: 'By due date', hint: 'Leaves out tasks without one' },
          ]}
          onChange={(value) => {
            change({ sort: value === 'due' ? 'due' : null });
          }}
        />
      ) : null}
    </>
  );
}
