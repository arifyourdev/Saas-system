'use client';

import type { Board, Task, TaskDetail } from '@saas/contracts';
import { useQueryClient } from '@tanstack/react-query';

import { useServices } from '@/services';
import { useOrg } from '../org/org-context';

const replaceIn = (board: Board | undefined, task: Task): Board | undefined =>
  board && {
    columns: board.columns.map((column) => ({
      ...column,
      tasks: column.tasks.map((other) => (other.id === task.id ? { ...other, ...task } : other)),
    })),
  };

/** Puts a changed task everywhere it is shown, so that the page need not wait for the server to say it again. */
export function useTaskCache() {
  const queryClient = useQueryClient();
  const { knownVersions } = useServices();
  const { keys } = useOrg();
  const show = (task: TaskDetail) => {
    queryClient.setQueryData(keys.task(task.id).detail, task);
    queryClient.setQueriesData<Board>({ queryKey: keys.project(task.projectId).board }, (board) =>
      replaceIn(board, task),
    );
  };
  return {
    show,
    /** After the server confirmed a change. */
    confirm: (task: TaskDetail) => {
      knownVersions.saw(task);
      show(task);
      const { summary, activity } = keys.project(task.projectId);
      for (const queryKey of [keys.tasks, keys.task(task.id).activity, summary, activity]) {
        void queryClient.invalidateQueries({ queryKey });
      }
    },
    /** After a change that affects more than the task itself. */
    recount: (projectId: string) => {
      const project = keys.project(projectId);
      const { board, detail, milestones, summary, activity } = project;
      for (const queryKey of [board, detail, milestones, summary, activity, keys.tasks]) {
        void queryClient.invalidateQueries({ queryKey });
      }
    },
  };
}
