import { createAttachmentSchema, createTaskSchema, taskQuerySchema } from '@saas/contracts';
import { describe, expect, test } from 'vitest';

import { keysFor } from '../../src/modules/projects/domain/project-key.js';
import { rankBetween } from '../../src/modules/tasks/domain/rank.js';
import { attachmentNamed } from '../../src/platform/storage/file-storage.js';

/** The same sequence on every run, so that a failure can be repeated. */
function random(seed: number): () => number {
  let state = seed;
  return () => {
    state = (Math.imul(state, 1103515245) + 12345) & 0x7fffffff;
    return state / 0x80000000;
  };
}

describe('positions on the board', () => {
  test('stay in order and unique through 20,000 moves to random places', () => {
    const next = random(7);
    const column: string[] = [];
    for (let move = 0; move < 20_000; move++) {
      const at = Math.floor(next() * (column.length + 1));
      const rank = rankBetween(column[at - 1] ?? null, column[at] ?? null);
      if (at > 0) expect(rank > (column[at - 1] ?? '')).toBe(true);
      if (at < column.length) expect(rank < (column[at] ?? '')).toBe(true);
      expect(rank).toMatch(/^[0-9A-Za-z]*[1-9A-Za-z]$/);
      column.splice(at, 0, rank);
    }
    expect(Math.max(...column.map((rank) => rank.length))).toBeLessThan(20);
  });

  test('do not grow when cards are only added at one end', () => {
    let [first, last] = [rankBetween(null, null), rankBetween(null, null)];
    for (let n = 0; n < 50_000; n++) [first, last] = [rankBetween(null, first), rankBetween(last, null)];
    expect([first.length, last.length]).toEqual([6, 6]);
  });

  test('work next to older values and at the very ends', () => {
    for (const [above, below] of [
      ['m1', 'm2'],
      ['m1', null],
      [null, 'm1'],
      ['zzzzzz', null],
      [null, '000001'],
      ['a', 'a1'],
    ] as const) {
      const rank = rankBetween(above, below);
      if (above) expect(rank > above).toBe(true);
      if (below) expect(rank < below).toBe(true);
    }
    expect(() => rankBetween('b', 'a')).toThrow();
    expect(() => rankBetween('a', 'a')).toThrow();
    expect(() => rankBetween('a', 'a0')).toThrow();
  });
});

test.each([
  ['Website relaunch', ['WR', 'WR2', 'WR3']],
  ['Website', ['WEB', 'WEB2', 'WEB3']],
  ['Über-Projekt', ['UP', 'UP2', 'UP3']],
  ['2027 roadmap plan', ['RP', 'RP2', 'RP3']],
  ['X', ['PRJ', 'PRJ2', 'PRJ3']],
  ['日本語', ['PRJ', 'PRJ2', 'PRJ3']],
])('makes keys for "%s"', (name, expected) => {
  const keys = keysFor(name);
  const first = expected.map(() => String(keys.next().value));
  expect(first).toEqual(expected);
  for (const key of first) expect(key).toMatch(/^[A-Z][A-Z0-9]{1,9}$/);
});

describe('file names', () => {
  const accepts = (fileName: string) => createAttachmentSchema.safeParse({ fileName, sizeBytes: 1 }).success;

  test.each(['report.pdf', 'Übersicht 2027 (final).xlsx', '写真.png', 'family 👩‍👩‍👧.jpg', "o'brien.txt"])(
    'allows %s',
    (name) => {
      expect(accepts(name)).toBe(true);
    },
  );
  test.each(['../../etc/passwd', 'a\\b', 'a\r\nX: y', 'photo\u202egpj.txt', 'setup.exe', 'run.BAT ', ''])(
    'refuses %j',
    (name) => {
      expect(accepts(name)).toBe(false);
    },
  );

  test('cannot break out of the download header', () => {
    expect(attachmentNamed('a"; filename="evil.html')).toBe(
      `attachment; filename="a_; filename=_evil.html"; filename*=UTF-8''a%22%3B%20filename%3D%22evil.html`,
    );
    expect(attachmentNamed("é'(1).txt")).toBe(
      `attachment; filename="_'(1).txt"; filename*=UTF-8''%C3%A9%27%281%29.txt`,
    );
  });
});

test('a task list says what a sort order or a search needs', () => {
  const problems = (query: object) =>
    taskQuerySchema.safeParse(query).error?.issues.map((issue) => issue.path.join('.')) ?? [];
  expect(problems({ sort: 'board' })).toEqual(['statusId']);
  expect(problems({ sort: '-updatedAt' })).toEqual(['projectId']);
  expect(problems({ q: 'x', sort: 'dueDate', closed: 'false' })).toEqual(['sort']);
  for (const narrow of [{ closed: 'false' }, { assignee: 'me' }, { projectId: crypto.randomUUID() }])
    expect(problems({ sort: 'dueDate', ...narrow })).toEqual([]);
  for (const wide of [{}, { closed: 'true' }, { assignee: 'none' }])
    expect(problems({ sort: 'dueDate', ...wide })).toEqual(['closed']);
  expect(problems({ q: 'x', cursor: 'y' })).toEqual(['cursor']);
  expect(problems({ assignee: 'me', closed: 'false', dueTo: '2027-01-31' })).toEqual([]);
  expect(problems({ dueTo: '2027-02-30' })).toEqual(['dueTo']);
});

// Whoever follows the API description must not be surprised in either direction.
test('spaces around a text count towards its limit, and alone they are no text', () => {
  const title = (value: string) => createTaskSchema.shape.title.safeParse(value).data;
  expect(title(` ${'a'.repeat(298)} `)).toBe('a'.repeat(298));
  expect([title(` ${'a'.repeat(300)}`), title('   '), title('')]).toEqual([undefined, undefined, undefined]);
});

test('estimates have two decimals, as in the database', () => {
  const accepts = (estimate: number) => createTaskSchema.safeParse({ title: 'T', estimate }).success;
  expect([0.1, 0.29, 1.15, 9_999.99].every(accepts)).toBe(true);
  expect([0.001, -1, 10_000].some(accepts)).toBe(false);
});
