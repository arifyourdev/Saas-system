'use client';

import { usePathname, useSearchParams } from 'next/navigation';
import { useMemo } from 'react';

import { readFilters, withFilters, type TaskFilters } from './filters';

/** Changes the address without asking the server for the page again: it would send the same one. */
export function useFilters() {
  const params = useSearchParams();
  const path = usePathname();
  const filters = useMemo(() => readFilters(params), [params]);
  return {
    filters,
    change: (change: { [Name in keyof TaskFilters]: TaskFilters[Name] | null }) => {
      window.history.replaceState(null, '', path + withFilters(new URLSearchParams(params), change));
    },
  };
}

/** Which task is open beside the list or board. The back button closes it. */
export function useOpenTask() {
  const params = useSearchParams();
  const path = usePathname();
  const go = (taskId: string | null, how: 'pushState' | 'replaceState') => {
    const next = new URLSearchParams(params);
    if (taskId) next.set('task', taskId);
    else next.delete('task');
    window.history[how](null, '', next.size === 0 ? path : `${path}?${next.toString()}`);
  };
  return {
    taskId: params.get('task'),
    open: (taskId: string) => {
      go(taskId, params.has('task') ? 'replaceState' : 'pushState');
    },
    close: () => {
      go(null, 'replaceState');
    },
  };
}
