import { randomUUID } from 'node:crypto';

import { hintTypes, type Hint } from '@saas/contracts';
import type { Redis } from 'ioredis';
import { afterEach, describe, expect, test, vi } from 'vitest';

import { Gathering } from '../../src/modules/realtime/domain/gathering.js';
import { liveEventTypes, mergeHints, toHints } from '../../src/modules/realtime/domain/hints.js';
import { placeOf, roomOf } from '../../src/modules/realtime/domain/rooms.js';
import type { DomainEvent } from '../../src/platform/events/event.js';
import { LiveFeed } from '../../src/platform/events/live-feed.js';
import { createLogger } from '../../src/platform/logging/logger.js';

const [orgId, projectId, taskId, id, actor] = Array.from({ length: 5 }, () => randomUUID()) as [
  string,
  string,
  string,
  string,
  string,
];
const event = (type: string, payload: DomainEvent['payload'] = {}, more = {}): DomainEvent => ({
  ...{ id: randomUUID(), type, orgId, aggregateId: id, aggregateVersion: 3 },
  ...{ payload, traceContext: null, occurredAt: '2026-12-27T10:00:00.000Z', ...more },
});

describe('who hears about an event', () => {
  test('changes in a project go to that project, with IDs only', () => {
    const payload = { projectId, changed: ['title'], assigneeUserId: randomUUID(), actorUserId: actor };
    expect(toHints(event('task.updated', { ...payload, title: 'Secret plan' }))).toEqual([
      {
        room: `org/${orgId}/project/${projectId}`,
        hint: {
          ...{ type: 'task.updated', orgId, projectId, taskId: id, id, version: 3 },
          ...{ changed: ['title'], actorUserId: actor },
        },
      },
    ]);
    const [comment] = toHints(event('comment.created', { projectId, taskId, actorUserId: actor }));
    expect(comment?.hint).toMatchObject({ type: 'comment.created', id, taskId, projectId });
  });

  test('the organization learns that a project changed, but not which one or by whom', () => {
    for (const type of ['project.created', 'project.updated', 'project.deleted']) {
      const toAll = toHints(event(type, { actorUserId: actor })).filter(
        ({ room }) => room === `org/${orgId}`,
      );
      expect(toAll, type).toHaveLength(1);
      expect(JSON.stringify(toAll[0]?.hint)).not.toContain(id);
      expect(JSON.stringify(toAll[0]?.hint)).not.toContain(actor);
    }
  });

  test('notifications go to one person, and not to someone who only wants the email', () => {
    const recipientUserId = randomUUID();
    const [own, ...others] = toHints(event('notification.created', { recipientUserId, inApp: true }));
    expect([own?.room, others]).toEqual([`org/${orgId}/user/${recipientUserId}`, []]);
    expect(toHints(event('notification.created', { recipientUserId, inApp: false }))).toEqual([]);
    expect(toHints(event('notification.created', {}))).toEqual([]);
  });

  test('nobody hears about anything else', () => {
    expect(toHints(event('user.email_requested', { projectId }))).toEqual([]);
    expect(toHints(event('session.revoked', { sessionIds: [id] }))).toEqual([]);
    expect(toHints(event('task.updated', { projectId }, { orgId: null }))).toEqual([]);
    expect(toHints(event('task.updated', { projectId: 'x' }))).toEqual([]);
    expect(toHints(event('task.updated', {}))).toEqual([]);
  });

  test('every kind of hint comes from an event that the worker sends', () => {
    const payload = { projectId, taskId, recipientUserId: actor };
    const made = new Set(
      liveEventTypes.flatMap((type) => toHints(event(type, payload)).map(({ hint }) => hint.type)),
    );
    expect([...made].sort()).toEqual([...hintTypes].sort());
  });
});

test('room names lead back to their place', () => {
  for (const place of [
    { orgId, projectId: null },
    { orgId, projectId },
  ])
    expect(placeOf(roomOf(place))).toEqual(place);
  expect(placeOf(`org/${orgId}/user/${actor}`)).toBeNull();
  expect(placeOf(`session/${id}`)).toBeNull();
  expect(placeOf('Xy_1-socketId')).toBeNull();
});

test('hints about the same thing become one that is true for both', () => {
  const hint = (more: Partial<Hint>): Hint => ({
    ...{
      type: 'task.updated',
      orgId,
      projectId,
      taskId: id,
      id,
      version: 1,
      changed: [],
      actorUserId: actor,
    },
    ...more,
  });
  const merged = mergeHints(
    hint({ version: 5, changed: ['title'] }),
    hint({ version: 4, changed: ['rank'] }),
  );
  expect(merged).toMatchObject({ version: 5, changed: ['title', 'rank'], actorUserId: actor });
  // Otherwise the first person would take the change of the second for their own, and ignore it.
  expect(mergeHints(hint({ actorUserId: randomUUID() }), hint({})).actorUserId).toBeNull();
});

describe('sending live updates', () => {
  afterEach(() => {
    vi.useRealTimers();
  });
  const setUp = () => {
    const publish = vi.fn<(channel: string, text: string) => Promise<number>>().mockResolvedValue(1);
    const redis = { publish, disconnect: vi.fn() } as unknown as Redis;
    const feed = new LiveFeed(redis, new Set(['task.updated']), createLogger('test', 'silent'));
    const sent = () =>
      publish.mock.calls.map(([, text]) => {
        const { events, gap } = JSON.parse(text) as { events: DomainEvent[]; gap: boolean };
        return [events.length, gap];
      });
    return { feed, publish, sent };
  };

  test('a lost message is announced with the next one', async () => {
    vi.useFakeTimers();
    const { feed, publish, sent } = setUp();
    publish.mockRejectedValueOnce(new Error('down'));
    await feed.publish([event('task.updated')]);
    await feed.publish([event('task.updated')]);
    await feed.publish([event('task.updated')]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sent()).toEqual([
      [1, false],
      [1, true],
      [1, false],
    ]);
    feed.onApplicationShutdown();
  });

  test('or by itself, as soon as Redis answers again', async () => {
    vi.useFakeTimers();
    const { feed, publish, sent } = setUp();
    publish.mockRejectedValueOnce(new Error('down')).mockRejectedValueOnce(new Error('still down'));
    await feed.publish([event('task.updated')]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(sent()).toEqual([
      [1, false],
      [0, true],
      [0, true],
    ]);
    feed.onApplicationShutdown();
  });
});

describe('questions that arrive together', () => {
  test('share one query, while the first and those about something else do not wait', async () => {
    const queries: [string, number[]][] = [];
    const gathering = new Gathering<number, number>(async (key, questions) => {
      queries.push([key, questions]);
      await Promise.resolve();
      return questions.map((n) => n * 10);
    });
    const answers = [1, 2, 3].map((n) => gathering.ask('a', n));
    answers.push(gathering.ask('b', 4));
    expect(queries).toEqual([
      ['a', [1]],
      ['b', [4]],
    ]);
    expect(await Promise.all(answers)).toEqual([10, 20, 30, 40]);
    expect(queries.slice(2)).toEqual([['a', [2, 3]]]);
    await gathering.ask('a', 5);
    expect(queries.at(-1)).toEqual(['a', [5]]);
  });

  test('fail together, and later ones are asked again', async () => {
    const answer = vi.fn((_key: string, questions: number[]) => Promise.resolve(questions));
    const gathering = new Gathering<number, number>(answer);
    const first = gathering.ask('a', 1);
    answer.mockRejectedValueOnce(new Error('database down'));
    const failing = [gathering.ask('a', 2), gathering.ask('a', 3)];
    expect(await first).toBe(1);
    for (const { status } of await Promise.allSettled(failing)) expect(status).toBe('rejected');
    expect(await gathering.ask('a', 4)).toBe(4);
    answer.mockResolvedValueOnce([]);
    await expect(gathering.ask('a', 5)).rejects.toThrow('one answer for each question');
  });
});
