import type { Board } from '@saas/contracts';
import { describe, expect, it } from 'vitest';

import { moveTo, placeOf, taskAfter } from '@/features/board/move';
import { task, uuid } from './support.js';

const [todo, doing] = [uuid(100), uuid(101)];
const column = (id: string, numbers: number[], nextCursor: string | null = null) => ({
  status: { id, name: id === todo ? 'To do' : 'Doing', category: id === todo ? 'todo' : 'in_progress' },
  tasks: numbers.map((n) => task(n, id)),
  total: numbers.length + (nextCursor ? 10 : 0),
  nextCursor,
});
const board = (...columns: ReturnType<typeof column>[]) => ({ columns }) as unknown as Board;
const shown = ({ columns }: Board) =>
  columns.map(({ tasks }) => tasks.map(({ key }) => Number(key.slice(4))));

describe('moving a card', () => {
  const start = board(column(todo, [1, 2, 3]), column(doing, [4, 5]));

  it('takes it out of one column and into another, and counts again', () => {
    const next = moveTo(start, uuid(2), doing, 1);
    expect(shown(next)).toEqual([
      [1, 3],
      [4, 2, 5],
    ]);
    expect(next.columns.map(({ total }) => total)).toEqual([2, 3]);
    expect(next.columns[1]?.tasks[1]?.status).toMatchObject({
      id: doing,
      name: 'Doing',
      category: 'in_progress',
    });
    expect(shown(start)).toEqual([
      [1, 2, 3],
      [4, 5],
    ]);
  });

  it('keeps the total within one column', () => {
    const next = moveTo(start, uuid(1), todo, 2);
    expect(shown(next)[0]).toEqual([2, 3, 1]);
    expect(next.columns[0]?.total).toBe(3);
    expect(placeOf(next, uuid(1))).toEqual({ statusId: todo, index: 2 });
  });

  it('changes nothing for a task that is gone', () => {
    expect(moveTo(start, uuid(99), doing, 0)).toBe(start);
    expect(taskAfter(start, uuid(99))).toBeNull();
  });

  it('names the task that follows, which is how the API wants it', () => {
    expect(taskAfter(moveTo(start, uuid(1), doing, 0), uuid(1))).toBe(uuid(4));
    expect(taskAfter(moveTo(start, uuid(1), doing, 2), uuid(1))).toBeNull();
  });

  it('does not send a card to the far end of a column that goes on', () => {
    const long = board(column(todo, [1, 2]), column(doing, [4, 5], 'more'));
    expect(taskAfter(moveTo(long, uuid(1), doing, 2), uuid(1))).toBe(uuid(5));
  });
});
