import type { Answer, Place } from '@saas/contracts';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { keys } from '@/api/keys';
import { Gatherer } from '@/live/gatherer';
import { KnownVersions } from '@/live/known-versions';
import { Live, type LiveEvents } from '@/live/live';
import { staleAfter } from '@/live/stale';
import { hintTypes, type Hint } from '@saas/contracts';
import { orgId, projectId, uuid } from './support.js';

const org: Place = { orgId, projectId: null };
const project: Place = { orgId, projectId };

/** Stands in for the connection of Socket.IO. */
class FakeSocket {
  connected = false;
  opened = 0;
  readonly sent: [string, unknown][] = [];
  answer: Answer = { ok: true };
  readonly #listeners = new Map<string, (data?: unknown) => void>();

  on(event: string, listener: (data?: unknown) => void) {
    this.#listeners.set(event, listener);
  }
  hear(event: string, data?: unknown) {
    if (event === 'connect') this.connected = true;
    if (event === 'disconnect' || event === 'connect_error') this.connected = false;
    this.#listeners.get(event)?.(data);
  }
  emit(event: string, data: unknown, answer: (answer: Answer) => void) {
    this.sent.push([event, data]);
    answer(this.answer);
  }
  connect() {
    this.opened += 1;
    return this;
  }
  disconnect() {
    this.connected = false;
    return this;
  }
  removeAllListeners() {
    this.#listeners.clear();
  }
}

function open() {
  const socket = new FakeSocket();
  const session = {
    token: vi.fn(() => Promise.resolve<string | null>('token')),
    renew: vi.fn(() => Promise.resolve<string | null>('token')),
    ended: vi.fn(),
  };
  const events = {
    hints: vi.fn(),
    missed: vi.fn(),
    left: vi.fn(),
    presence: vi.fn(),
    connected: vi.fn(),
  } satisfies LiveEvents;
  const visible = vi.fn(() => true);
  const live = new Live({ connect: () => socket as never, session, events, random: () => 0.5, visible });
  return { live, socket, session, events, visible };
}

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe('Live', () => {
  it('joins what is on the screen once, and leaves when the last one is gone', () => {
    const { live, socket } = open();
    const leaveOrg = live.enter(org);
    socket.hear('connect');
    const first = live.enter(project);
    const second = live.enter(project);
    expect(socket.sent).toEqual([
      ['join', org],
      ['join', project],
    ]);
    first();
    first();
    expect(socket.sent).toHaveLength(2);
    second();
    expect(socket.sent.at(-1)).toEqual(['leave', project]);
    leaveOrg();
    expect(socket.connected).toBe(false);
  });

  it('joins again after a break, and reads what it may have missed', () => {
    const { live, socket, events } = open();
    live.enter(org);
    socket.hear('connect');
    expect(events.missed).not.toHaveBeenCalled();
    socket.hear('disconnect', 'transport close');
    socket.hear('connect');
    expect(socket.sent).toEqual([
      ['join', org],
      ['join', org],
    ]);
    expect(events.missed).toHaveBeenCalledWith(null);
  });

  it('reads again now and then where WebSockets are blocked, but only for someone who looks', () => {
    const { live, socket, events, visible } = open();
    live.enter(org);
    socket.hear('connect_error', new Error('websocket error'));
    vi.advanceTimersByTime(74_000);
    expect(events.missed).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1_000);
    expect(events.missed.mock.calls).toEqual([[null]]);
    visible.mockReturnValue(false);
    vi.advanceTimersByTime(300_000);
    expect(events.missed).toHaveBeenCalledTimes(1);
    visible.mockReturnValue(true);
    vi.advanceTimersByTime(75_000);
    expect(events.missed).toHaveBeenCalledTimes(2);
    socket.hear('connect');
    vi.advanceTimersByTime(300_000);
    expect(events.missed).toHaveBeenCalledTimes(2);
    live.close();
    vi.advanceTimersByTime(300_000);
    expect(events.missed).toHaveBeenCalledTimes(2);
  });

  it('comes back when the server closes the connection, which Socket.IO does not do', () => {
    const { live, socket } = open();
    live.enter(org);
    socket.hear('connect');
    socket.hear('disconnect', 'transport close');
    vi.advanceTimersByTime(120_000);
    expect(socket.opened).toBe(1);
    socket.hear('disconnect', 'io server disconnect');
    vi.advanceTimersByTime(1_500);
    expect(socket.opened).toBe(2);
  });

  it('does not wait for a hanging attempt once the network is back', () => {
    const { live, socket } = open();
    live.networkBack();
    expect(socket.opened).toBe(0);
    live.enter(org);
    socket.hear('connect');
    live.networkBack();
    expect(socket.connected).toBe(true);
    expect(socket.opened).toBe(1);
    socket.hear('disconnect', 'transport close');
    live.networkBack();
    expect(socket.opened).toBe(2);
  });

  it('gets a new token when the old one is refused, and stops when there is none', async () => {
    const { live, socket, session } = open();
    live.enter(org);
    const refused = { data: { code: 'unauthenticated' } };
    socket.hear('connect_error', refused);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(socket.opened).toBe(2);
    session.renew.mockResolvedValue(null);
    socket.hear('connect_error', refused);
    await vi.advanceTimersByTimeAsync(600_000);
    expect(socket.opened).toBe(2);
  });

  it('spreads out reading again after the server asked everyone to', () => {
    const { live, socket, events } = open();
    live.enter(org);
    socket.hear('connect');
    socket.hear('resync', { place: org, withinMs: 4_000 });
    vi.advanceTimersByTime(1_999);
    expect(events.missed).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(events.missed).toHaveBeenCalledWith(org);
  });

  it('tries again to join when the server could not, but not when it refused', () => {
    const { live, socket } = open();
    socket.answer = { ok: false, code: 'unavailable' };
    live.enter(org);
    socket.hear('connect');
    socket.answer = { ok: false, code: 'not_found' };
    vi.advanceTimersByTime(1_000);
    expect(socket.sent).toHaveLength(2);
    vi.advanceTimersByTime(60_000);
    expect(socket.sent).toHaveLength(2);
  });

  it('says again what this person looks at after joining the project again', () => {
    const { live, socket } = open();
    live.enter(project);
    socket.hear('connect');
    const look = { projectId, taskId: uuid(9) };
    live.look(look as never);
    socket.hear('disconnect', 'transport close');
    socket.hear('connect');
    expect(socket.sent.filter(([event]) => event === 'look')).toEqual([
      ['look', look],
      ['look', look],
    ]);
  });

  it('forgets a place that access was lost to, and ends the session when told', () => {
    const { live, socket, events, session } = open();
    live.enter(project);
    socket.hear('connect');
    socket.hear('left', project);
    expect(events.left).toHaveBeenCalledWith(project);
    socket.hear('disconnect', 'transport close');
    socket.hear('connect');
    expect(socket.sent).toEqual([['join', project]]);
    socket.hear('ended');
    expect(session.ended).toHaveBeenCalled();
  });
});

describe('Gatherer', () => {
  it('reads the first at once, and what follows together', () => {
    const read = vi.fn();
    const gatherer = new Gatherer(read, 1_000);
    gatherer.add([['a']]);
    expect(read).toHaveBeenLastCalledWith([['a']]);
    gatherer.add([['b'], ['c']]);
    gatherer.add([['b']]);
    expect(read).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1_000);
    expect(read).toHaveBeenLastCalledWith([['b'], ['c']]);
    vi.advanceTimersByTime(5_000);
    expect(read).toHaveBeenCalledTimes(2);
    gatherer.add([['d']]);
    expect(read).toHaveBeenCalledTimes(3);
  });

  it('reads nothing more after it was stopped', () => {
    const read = vi.fn();
    const gatherer = new Gatherer(read, 1_000);
    gatherer.add([['a']]);
    gatherer.add([['b']]);
    gatherer.stop();
    vi.advanceTimersByTime(5_000);
    expect(read).toHaveBeenCalledTimes(1);
  });
});

const hint = (type: Hint['type'], more: Partial<Hint> = {}): Hint =>
  ({ type, orgId, projectId, taskId: uuid(5), id: uuid(5), version: 3, changed: [], ...more }) as Hint;

describe('hints', () => {
  it('always lead to reading something of that organization', () => {
    for (const type of hintTypes) {
      const stale = staleAfter(hint(type));
      expect(stale.length, type).toBeGreaterThan(0);
      expect(JSON.stringify(stale), type).toContain(orgId);
    }
  });

  it('of a new kind are left alone', () => {
    expect(staleAfter(hint('something.new' as never))).toEqual([]);
  });

  it('about tasks read again how far milestones are, if that changed', () => {
    const progress = ['org', orgId, 'project', projectId, 'milestones', 'progress'];
    for (const field of ['status', 'milestoneId']) {
      expect(staleAfter(hint('task.updated', { changed: [field] })), field).toContainEqual(progress);
    }
    for (const type of ['task.created', 'task.deleted', 'milestone.updated'] as const) {
      const stale = staleAfter(hint(type));
      expect(
        stale.some((key) => progress.join().startsWith(key.join())),
        type,
      ).toBe(true);
    }
    expect(staleAfter(hint('task.updated', { changed: ['title'] }))).not.toContainEqual(progress);
  });

  // They did, and it was half of all requests of a team at work.
  it('about tasks do not read the project and the names of its milestones again', () => {
    const { detail, milestones } = keys.org(orgId).project(projectId);
    for (const type of ['task.created', 'task.updated', 'task.deleted'] as const) {
      const stale = staleAfter(hint(type, { changed: ['status', 'milestoneId'] }));
      for (const key of [detail, milestones]) expect(stale, type).not.toContainEqual(key);
    }
  });

  it('about any change to a task reach the summary of its project', () => {
    // A new priority, person or date changes a chart there, and everything shows as recent activity.
    for (const type of ['task.created', 'task.updated', 'task.deleted', 'workflow.changed'] as const) {
      const stale = staleAfter(hint(type, { changed: ['priority'] }));
      expect(stale, type).toContainEqual(['org', orgId, 'project', projectId, 'summary']);
      expect(stale, type).toContainEqual(['org', orgId, 'project', projectId, 'activity']);
    }
  });

  it('about a change this tab made itself are ignored, and later ones are not', () => {
    const known = new KnownVersions();
    known.saw({ id: uuid(5), version: 3 });
    expect(known.covers(hint('task.updated'))).toBe(true);
    expect(known.covers(hint('task.updated', { version: 4 }))).toBe(false);
    expect(known.covers(hint('task.deleted'))).toBe(false);
    for (let n = 10; n < 220; n++) known.saw({ id: uuid(n), version: 1 });
    expect(known.covers(hint('task.updated'))).toBe(false);
  });
});
