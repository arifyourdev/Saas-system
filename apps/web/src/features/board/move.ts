import type { Board, Task } from '@saas/contracts';

type Column = Board['columns'][number];

const without = (column: Column, taskId: string): Column => {
  const tasks = column.tasks.filter(({ id }) => id !== taskId);
  return tasks.length === column.tasks.length ? column : { ...column, tasks, total: column.total - 1 };
};

/** The board with a task at this place of a column. Everything else keeps its order. */
export function moveTo(board: Board, taskId: string, statusId: string, index: number): Board {
  const task = findTask(board, taskId);
  if (!task) return board;
  return {
    columns: board.columns.map((before) => {
      const column = without(before, taskId);
      if (column.status.id !== statusId) return column;
      const { id, name, category } = column.status;
      const moved: Task = { ...task, status: { id, name, category } };
      return { ...column, tasks: column.tasks.toSpliced(index, 0, moved), total: column.total + 1 };
    }),
  };
}

export const findTask = (board: Board, taskId: string): Task | undefined =>
  board.columns.flatMap(({ tasks }) => tasks).find(({ id }) => id === taskId);

export function placeOf(board: Board, taskId: string): { statusId: string; index: number } | null {
  for (const { status, tasks } of board.columns) {
    const index = tasks.findIndex(({ id }) => id === taskId);
    if (index >= 0) return { statusId: status.id, index };
  }
  return null;
}

/**
 * The task that this one now comes before, which is how the API names a place. Null means the end of the column. If
 * the column has more tasks than are on the screen, its end is far below, so the task goes above the last one shown.
 */
export function taskAfter(board: Board, taskId: string): string | null {
  const place = placeOf(board, taskId);
  const column = board.columns.find(({ status }) => status.id === place?.statusId);
  if (!place || !column) return null;
  const next = column.tasks[place.index + 1];
  if (next) return next.id;
  return column.nextCursor === null ? null : (column.tasks[place.index - 1]?.id ?? null);
}
