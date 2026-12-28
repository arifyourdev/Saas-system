import { changesSchema, type Change } from '@saas/contracts';
import { describe, expect, test } from 'vitest';

import { todayIn } from '../../src/modules/ai-gateway/application/today.js';
import { inOrder, problemsIn } from '../../src/modules/ai-gateway/domain/changes.js';
import { creditsFor, features, toolNames } from '../../src/modules/ai-gateway/domain/features.js';
import { forecast } from '../../src/modules/ai-gateway/domain/forecast.js';

const task = (ref: string, fields: object = {}): Change =>
  changesSchema.parse([{ type: 'create_task', ref, title: ref, ...fields }])[0] as Change;
const milestone = (ref: string): Change =>
  changesSchema.parse([{ type: 'create_milestone', ref, name: ref, dueDate: null }])[0] as Change;
const to = (ref: string) => ({ ref });

describe('suggested changes', () => {
  test('that fit together have no problems', () => {
    const changes = [
      task('c', { parent: to('b') }),
      milestone('m'),
      task('b', { milestone: to('m'), after: [to('a')] }),
      task('a', { startDate: '2027-01-01', dueDate: '2027-01-01' }),
    ];
    expect(problemsIn(changes)).toEqual([]);
    expect(inOrder(changes).map(({ index }) => index)).toEqual([1, 2, 3, 0]);
  });

  test.each([
    ['a name used twice', [task('a'), task('a')], '1.ref'],
    ['a name shared by a task and a milestone', [milestone('a'), task('a')], '1.ref'],
    ['an unknown milestone', [task('a', { milestone: to('m') })], '0.milestone'],
    ['a milestone as the parent', [milestone('m'), task('a', { parent: to('m') })], '1.parent'],
    ['itself as the parent', [task('a', { parent: to('a') })], '0.parent'],
    [
      'a subtask of a subtask',
      [task('a'), task('b', { parent: to('a') }), task('c', { parent: to('b') })],
      '2.parent',
    ],
    ['a task before itself', [task('a', { after: [to('a')] })], '0.after'],
    [
      'a due date before the start',
      [task('a', { startDate: '2027-01-02', dueDate: '2027-01-01' })],
      '0.dueDate',
    ],
  ])('with %s are refused', (_, changes, path) => {
    expect(problemsIn(changes).map((problem) => problem.path)).toEqual([path]);
  });

  test('that wait for each other in a circle are refused, however long it is', () => {
    const ring = ['a', 'b', 'c', 'd'].map((ref, i, all) =>
      task(ref, { after: [to(all[(i + 1) % 4] ?? '')] }),
    );
    expect(problemsIn(ring)).toHaveLength(4);
    expect(problemsIn(ring.slice(0, 3)).map(({ path }) => path)).toEqual(['2.after']); // d is missing
  });
});

describe('the forecast', () => {
  const at = { today: '2027-01-01', donePerWeek: [2, 0, 4, 2] }; // two a week
  test('works on one milestone after another', () => {
    const goals = [
      { name: 'one', dueDate: '2027-01-10', open: 4 },
      { name: 'two', dueDate: '2027-01-20', open: 3 },
      { name: 'three', dueDate: null, open: 1 },
    ];
    expect(forecast(goals, at)).toEqual([
      { expected: '2027-01-15', daysLate: 5 },
      { expected: '2027-01-26', daysLate: 6 },
      { expected: '2027-01-29', daysLate: null },
    ]);
  });

  test('says nothing when nothing gets done, and does not run into the next century', () => {
    const goal = { name: 'one', dueDate: '2027-01-10', open: 4 };
    expect(forecast([goal], { ...at, donePerWeek: [0, 0, 0, 0] })).toEqual([
      { expected: null, daysLate: null },
    ]);
    expect(forecast([{ ...goal, open: 9_999 }], { ...at, donePerWeek: [0, 0, 0, 1] })[0]?.expected).toBe(
      '2036-12-29',
    );
    expect(forecast([{ ...goal, open: 0 }], at)).toEqual([{ expected: '2027-01-01', daysLate: 0 }]);
  });
});

test('today is the day where the organization is', () => {
  const now = new Date('2026-12-31T23:30:00Z');
  expect(todayIn('UTC', now)).toEqual({ date: '2026-12-31', weekday: 'Thursday', timezone: 'UTC' });
  expect(todayIn('Asia/Karachi', now)).toMatchObject({ date: '2027-01-01', weekday: 'Friday' });
});

test('every cent that was begun is a credit, and no feature has a tool that is not on the list', () => {
  expect([0, 1, 10_000, 10_001].map(creditsFor)).toEqual([0, 1, 1, 2]);
  for (const { tools, credits } of Object.values(features)) {
    expect(toolNames).toEqual(expect.arrayContaining([...tools]));
    expect(credits.min).toBeLessThanOrEqual(credits.max);
  }
  expect(toolNames.filter((name) => /delete|remove|invite|export|pay/.test(name))).toEqual([]);
});
