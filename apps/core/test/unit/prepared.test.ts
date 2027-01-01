import { Kysely, PostgresAdapter, PostgresIntrospector, PostgresQueryCompiler, DummyDriver } from 'kysely';
import { expect, test } from 'vitest';

import { keepPlan, StatementNames } from '../../src/platform/database/prepared.js';

const db = new Kysely<{ tasks: { id: string } }>({
  dialect: {
    createAdapter: () => new PostgresAdapter(),
    createDriver: () => new DummyDriver(),
    createIntrospector: (instance) => new PostgresIntrospector(instance),
    createQueryCompiler: () => new PostgresQueryCompiler(),
  },
});
const read = db.selectFrom('tasks').select('id');

test('only marked statements get a name, and the same one each time', () => {
  const names = new StatementNames();
  const kept = read.modifyFront(keepPlan).compile().sql;
  expect(names.of(kept)).toMatch(/^s[0-9a-f]{24}$/);
  expect(names.of(kept)).toBe(names.of(kept));
  expect(new StatementNames().of(kept)).toBe(names.of(kept));
  expect(names.of(read.compile().sql)).toBeUndefined();
});

test('names no more than PgBouncer keeps, and goes on with those it has', () => {
  const names = new StatementNames();
  const texts = Array.from({ length: 151 }, (_, i) => `select /* keep plan */ ${i}`);
  const given = texts.map((text) => names.of(text));
  expect(new Set(given.slice(0, 150)).size).toBe(150);
  expect(given[150]).toBeUndefined();
  expect(names.of(texts[0] ?? '')).toBe(given[0]);
});
