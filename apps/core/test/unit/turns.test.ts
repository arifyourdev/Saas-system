import { afterEach, expect, test, vi } from 'vitest';

import { Turns } from '../../src/platform/database/turns.js';

/** Work that goes on until told to stop, and how much of it runs. */
function work() {
  const stops: (() => void)[] = [];
  return { stops, start: () => new Promise<void>((resolve) => stops.push(resolve)) };
}
const settled = () => new Promise((resolve) => setImmediate(resolve));
afterEach(() => void vi.useRealTimers());

test('one organization holds at most its share, and others go ahead', async () => {
  const turns = new Turns({ all: 3, forOne: 2 });
  const [a, b] = [work(), work()];
  const all = [1, 2, 3, 4].map(() => turns.take('a', a.start));
  all.push(turns.take('b', b.start));
  await settled();
  expect([a.stops.length, b.stops.length]).toEqual([2, 1]);

  a.stops[0]?.();
  await settled();
  expect(a.stops.length).toBe(3);
  for (let i = 0; i < 4; i++) {
    a.stops[i]?.();
    await settled();
  }
  b.stops[0]?.();
  await Promise.all(all);
});

test('below that share, everyone is served in the order of arrival', async () => {
  const turns = new Turns({ all: 2, forOne: 1 });
  const order: string[] = [];
  const { stops, start } = work();
  const come = (key: string | null, name: string) =>
    turns.take(key, () => {
      order.push(name);
      return start();
    });
  const all = [come('a', 'a1'), come('b', 'b1'), come('b', 'b2'), come('c', 'c1'), come(null, 'nobody')];
  await settled();
  expect(order).toEqual(['a1', 'b1']);
  // b waits first, but still holds its share.
  stops[0]?.();
  await settled();
  expect(order).toEqual(['a1', 'b1', 'c1']);
  stops[1]?.();
  await settled();
  expect(order).toEqual(['a1', 'b1', 'c1', 'b2']);
  stops[2]?.();
  await settled();
  expect(order).toEqual(['a1', 'b1', 'c1', 'b2', 'nobody']);
  stops[3]?.();
  stops[4]?.();
  await Promise.all(all);
});

test('a failure gives the place to the next one', async () => {
  const turns = new Turns({ all: 1, forOne: 1 });
  const failed = turns.take('a', () => Promise.reject(new Error('stop')));
  const next = turns.take('b', () => Promise.resolve('done'));
  await expect(failed).rejects.toThrow('stop');
  expect(await next).toBe('done');
  expect(await turns.take('a', () => Promise.resolve('again'))).toBe('again');
});

test('refuses an organization that already has enough in the line, and nobody else', async () => {
  const turns = new Turns({ all: 1, forOne: 1, waiting: 2 });
  const { stops, start } = work();
  const all = [1, 2, 3].map(() => turns.take('a', start));
  await expect(turns.take('a', start)).rejects.toMatchObject({
    ...{ code: 'unavailable', detail: 'Your organization is doing too much at once. Try again shortly' },
    retryAfterSeconds: expect.any(Number),
  });
  all.push(turns.take('b', start));
  stops[0]?.();
  await settled();
  // One of them has left the line, so there is room for another.
  all.push(turns.take('a', start));
  for (let i = 1; i < 5; i++) {
    stops[i]?.();
    await settled();
  }
  await Promise.all(all);
  expect(stops).toHaveLength(5);
});

test('an organization rests after its work, in proportion to it and at most a second, and others go ahead', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'performance'] });
  const turns = new Turns({ all: 1, forOne: 1, rest: 3 });
  const order: string[] = [];
  const come = (key: string, ms: number) =>
    turns.take(key, () => {
      order.push(`${key} at ${performance.now() - began}`);
      return new Promise<void>((resolve) => setTimeout(resolve, ms));
    });
  const began = performance.now();
  const all = [come('a', 20), come('a', 700), come('a', 1), come('b', 5)];
  await vi.advanceTimersByTimeAsync(3_000);
  await Promise.all(all);
  expect(order).toEqual(['a at 0', 'b at 20', 'a at 80', 'a at 1780']);
});
