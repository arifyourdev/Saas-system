import type { ProjectSummary, StatusCategory } from '@saas/contracts';
import { describe, expect, it } from 'vitest';

import { byCategory, compare, ticksUpTo } from '@/features/projects/summary-math';
import { colorOf } from '@/ui/color-of';
import { uuid } from './support.js';

const column = (name: string, category: StatusCategory, total: number, n: number) =>
  ({
    status: { id: uuid(n), name, category, position: n },
    total,
  }) as unknown as ProjectSummary['statuses'][number];

describe('the ring of a project', () => {
  it('puts columns that mean the same together, and goes from finished to not started', () => {
    const parts = byCategory([
      column('To do', 'todo', 5, 1),
      column('In progress', 'in_progress', 2, 2),
      column('In review', 'in_progress', 1, 3),
      column('Done', 'done', 2, 4),
    ]);
    expect(parts.map(({ category, total, share, from }) => [category, total, share, from])).toEqual([
      ['done', 2, 0.2, 0],
      ['in_progress', 3, 0.3, 0.2],
      ['todo', 5, 0.5, 0.5],
    ]);
    expect(parts[1]?.columns.map(({ status }) => status.name)).toEqual(['In progress', 'In review']);
  });
  it('does not divide by nothing', () => {
    expect(byCategory([column('To do', 'todo', 0, 1)])).toMatchObject([{ total: 0, share: 0, from: 0 }]);
  });
});

describe('the axis of a chart', () => {
  it.each([
    [0, [0, 1]],
    [3, [0, 1, 2, 3]],
    [6, [0, 2, 4, 6]],
    [9, [0, 5, 10]],
    [37, [0, 10, 20, 30, 40]],
    [1000, [0, 500, 1000]],
  ])('up to %d has few and whole steps', (highest, ticks) => {
    expect(ticksUpTo(highest)).toEqual(ticks);
  });
  it('always reaches the highest value with at most five steps', () => {
    for (let highest = 0; highest < 3_000; highest += 7) {
      const ticks = ticksUpTo(highest);
      expect(ticks.at(-1)).toBeGreaterThanOrEqual(highest);
      expect(ticks.length).toBeLessThanOrEqual(5);
      expect(ticks.every(Number.isInteger)).toBe(true);
    }
  });
});

it('a week is compared with the one before', () => {
  expect(compare(5, 2)).toBe('3 more than the week before');
  expect(compare(2, 5)).toBe('3 fewer than the week before');
  expect(compare(2, 2)).toBe('Same as the week before');
});

it('people and projects keep their color, whatever their ID', () => {
  for (let n = 0; n < 256; n++) {
    const id = `0190a000-0000-7000-8000-00000000${n.toString(16).padStart(4, '0')}`;
    expect(colorOf(id)).toMatch(/^bg-\[oklch\(/);
    expect(colorOf(id)).toBe(colorOf(id));
  }
});
