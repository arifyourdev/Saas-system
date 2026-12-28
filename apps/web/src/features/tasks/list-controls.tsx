'use client';

import { Picker } from '@/ui/picker';
import { useFilters } from './use-filters';

/** Which tasks, and in which order. */
export function ListControls() {
  const { filters, change } = useFilters();
  const { state = 'open', sort = 'newest', due, q } = filters;
  return (
    <>
      <Picker
        label="Due"
        look="filter"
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
        <span className={due ? 'font-medium' : ''}>
          {due === 'overdue' ? 'Overdue' : due === 'week' ? 'In the next 7 days' : 'Due'}
        </span>
      </Picker>
      <Picker
        label="Open or finished"
        look="filter"
        value={state}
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
