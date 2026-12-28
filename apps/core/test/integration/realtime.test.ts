import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  realtimePath,
  type Answer,
  type ClientEvents,
  type Comment,
  type Hint,
  type Look,
  type Place,
  type Presence,
  type ProjectDetail,
  type Resync,
  type ServerEvents,
  type TaskDetail,
} from '@saas/contracts';
import { io, type Socket } from 'socket.io-client';
import { afterEach, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import { AccessTokens } from '../../src/modules/identity/infrastructure/access-tokens.js';
import { AccessKeeper } from '../../src/modules/realtime/application/access-keeper.js';
import { PresenceTracker } from '../../src/modules/realtime/application/presence-tracker.js';
import { loadApiConfig } from '../../src/platform/config/config.js';
import { connectRedis } from '../../src/platform/queue/redis.js';
import {
  addMember,
  admin,
  baseEnv,
  createOrgWithRoles,
  ifMatch,
  joinProject,
  logger,
  setLimit,
  signedIn,
  signingKey,
  startApi,
  startRealtime,
  startWorker,
  urls,
  webUrl,
  type Org,
} from './support.js';

type Person = Awaited<ReturnType<typeof addMember>>;

let api: NestFastifyApplication;
let keysUrl: string;
/** Two processes, because in production people are spread over several. */
let one: Awaited<ReturnType<typeof startRealtime>>;
let two: Awaited<ReturnType<typeof startRealtime>>;
let org: Org;
let base: string;
let owner: Person;
let project: ProjectDetail;

const open: Page[] = [];

/** An open browser tab. */
class Page {
  readonly hints: Hint[] = [];
  readonly messages: Hint[][] = [];
  readonly resyncs: Resync[] = [];
  readonly left: Place[] = [];
  readonly presence: Presence[] = [];
  ended = 0;
  readonly socket: Socket<ServerEvents, ClientEvents>;

  constructor(url: string, token: unknown, options: { origin?: string } = {}) {
    this.socket = io(url, {
      ...{ path: realtimePath, transports: ['websocket'], forceNew: true, reconnectionDelay: 50 },
      auth: { token },
      extraHeaders: { origin: options.origin ?? webUrl },
    });
    this.socket.on('hints', (hints) => {
      this.messages.push(hints);
      this.hints.push(...hints);
    });
    this.socket.on('resync', (resync) => this.resyncs.push(resync));
    this.socket.on('left', (place) => this.left.push(place));
    this.socket.on('presence', (presence) => this.presence.push(presence));
    this.socket.on('ended', () => this.ended++);
    open.push(this);
  }

  static async open(person: { b: { token: string | null } }, url = one.url): Promise<Page> {
    const page = new Page(url, person.b.token);
    expect(await page.outcome()).toBe('connected');
    return page;
  }

  /** `connected`, the code of the refusal, or `failed` if there was no answer about this person. */
  outcome(): Promise<string> {
    return new Promise((resolve) => {
      this.socket.once('connect', () => {
        resolve('connected');
      });
      this.socket.once('connect_error', (error) => {
        resolve((error as { data?: { code: string } }).data?.code ?? 'failed');
      });
      this.socket.once('disconnect', () => {
        resolve('failed');
      });
    });
  }

  private async ask(message: keyof ClientEvents, about: Place | Look): Promise<string> {
    const answer = (await this.socket.timeout(5_000).emitWithAck(message, about as never)) as Answer;
    return answer.ok ? 'ok' : answer.code;
  }
  async join(projectId: string | null = null, orgId = org.id): Promise<string> {
    return await this.ask('join', { orgId, projectId });
  }
  async leave(projectId: string | null): Promise<string> {
    return await this.ask('leave', { orgId: org.id, projectId });
  }
  async look(look: Look): Promise<string> {
    return await this.ask('look', look);
  }

  /** Waits for a hint that something happened to this thing. */
  async hint(type: string, id: string | null): Promise<Hint> {
    return await vi.waitFor(
      () => {
        const found = this.hints.find((hint) => hint.type === type && hint.id === id);
        if (!found) throw new Error(`no ${type} among ${this.hints.map((hint) => hint.type).join(', ')}`);
        return found;
      },
      { timeout: 5_000, interval: 10 },
    );
  }

  /** Who was in the project according to the last list, as `user` or `user task`. */
  present = (): string[] =>
    (this.presence.at(-1)?.people ?? []).map(({ userId, taskId }) =>
      taskId ? `${userId} ${taskId}` : userId,
    );
}

const until = (condition: () => unknown, timeout = 5_000): Promise<unknown> =>
  vi.waitUntil(condition, { timeout, interval: 10 });

const createProject = async (input: object = {}): Promise<ProjectDetail> => {
  const answer = await owner.b.post(`${base}/projects`, { name: 'Web', ...input });
  expect(answer.status, JSON.stringify(answer.body)).toBe(201);
  return answer.body as ProjectDetail;
};
const createTask = async (projectId = project.id, person = owner): Promise<TaskDetail> => {
  const answer = await person.b.post(`${base}/projects/${projectId}/tasks`, { title: 'Very secret title' });
  expect(answer.status, JSON.stringify(answer.body)).toBe(201);
  return answer.body as TaskDetail;
};

beforeAll(async () => {
  [api] = await Promise.all([startApi(), startWorker()]);
  await api.listen(0, '127.0.0.1');
  keysUrl = `${await api.getUrl()}/.well-known/jwks.json`;
  [one, two] = await Promise.all([
    startRealtime({ AUTH_KEYS_URL: keysUrl }),
    startRealtime({ AUTH_KEYS_URL: keysUrl }),
  ]);
  for (const { url } of [one, two]) {
    await vi.waitFor(async () => {
      expect((await fetch(`${url}/health/ready`)).status).toBe(200);
    });
  }
});

beforeEach(async () => {
  org = await createOrgWithRoles();
  base = `/v1/orgs/${org.id}`;
  await Promise.all([setLimit(org.id, 'seats', null), setLimit(org.id, 'projects', null)]);
  owner = await addMember(api, org, 'owner', 'Olivia Owner');
  project = await createProject();
});

afterEach(() => {
  for (const page of open.splice(0)) page.socket.disconnect();
});

describe('connecting', () => {
  test('takes a token of a live session, and says why when it refuses', async () => {
    const { b, userId } = await signedIn(api);
    expect(await new Page(one.url, b.token).outcome()).toBe('connected');
    const session = await admin.query<{ id: string }>('SELECT id FROM identity.sessions WHERE user_id = $1', [
      userId,
    ]);
    const sessionId = session.rows[0]?.id ?? '';
    // Same key ID, issuer and format as the real one, but not our key.
    const forger = new AccessTokens(loadApiConfig({ ...baseEnv, AUTH_SIGNING_KEYS: signingKey('test1') }));
    const tokens = api.get(AccessTokens, { strict: false });
    for (const [name, token] of [
      ['nothing', undefined],
      ['no text', { a: 1 }],
      ['garbage', 'x.y.z'],
      ['a token signed with another key', await forger.sign(userId, sessionId)],
      ['the session of someone else', await tokens.sign(owner.userId, sessionId)],
      ['a session that never was', await tokens.sign(userId, randomUUID())],
    ] as const) {
      expect(await new Page(one.url, token).outcome(), name).toBe('unauthenticated');
    }
    await b.send('DELETE', `/v1/me/sessions/${sessionId}`);
    expect(await new Page(one.url, b.token).outcome()).toBe('unauthenticated');
  });

  test('is only possible from our own pages', async () => {
    const page = new Page(one.url, owner.b.token, { origin: 'https://evil.example' });
    expect(await page.outcome()).toBe('failed');
  });

  test('a problem on our side is not an answer: the browser tries again by itself', async () => {
    const { url } = await startRealtime({ AUTH_KEYS_URL: 'http://127.0.0.1:1/jwks.json' });
    const page = new Page(url, owner.b.token);
    let attempts = 0;
    page.socket.io.on('reconnect_attempt', () => attempts++);
    expect(await page.outcome()).toBe('failed');
    await until(() => attempts >= 2);
  });

  test('has limits for one person', async () => {
    const person = await signedIn(api);
    const outcomes = await Promise.all(
      Array.from({ length: 25 }, () => new Page(one.url, person.b.token).outcome()),
    );
    expect(outcomes.filter((outcome) => outcome === 'connected')).toHaveLength(20);
    expect(outcomes.filter((outcome) => outcome === 'limit_reached')).toHaveLength(5);
    // Someone else is not affected, and closing one makes room.
    await Page.open(owner);
    open.find((page) => page.socket.connected)?.socket.disconnect();
    await vi.waitFor(async () => {
      expect(await new Page(one.url, person.b.token).outcome()).toBe('connected');
    });
  });

  test('ends for a flood of messages, and for a message that is too large', async () => {
    const [flood, large] = [await Page.open(owner), await Page.open(owner)];
    const reasons: string[] = [];
    flood.socket.on('disconnect', (reason) => reasons.push(reason));
    for (let i = 0; i < 101; i++) flood.socket.emit('look', null, () => undefined);
    await until(() => reasons.length > 0);
    expect(reasons).toEqual(['io server disconnect']);
    let closed = false;
    large.socket.on('disconnect', () => (closed = true));
    large.socket.emit('join', { orgId: 'x'.repeat(20_000) }, () => undefined);
    await until(() => closed);
  });
});

describe('joining', () => {
  test('is allowed where the REST API would open it, and answers the same otherwise', async () => {
    const other = await createOrgWithRoles();
    const stranger = await addMember(api, other, 'owner');
    const member = await addMember(api, org, 'member');
    const hidden = await createProject({ visibility: 'private' });
    const page = await Page.open(member);
    expect(await page.join()).toBe('ok');
    expect(await page.join(project.id)).toBe('ok');
    expect(await page.join(hidden.id)).toBe('not_found');
    expect(await page.join(randomUUID())).toBe('not_found');
    expect(await page.join(null, other.id)).toBe('not_found');
    expect(await page.join(project.id, other.id)).toBe('not_found');
    expect(await page.join('project')).toBe('validation_failed');

    const outside = await Page.open(stranger);
    expect(await outside.join()).toBe('not_found');
    expect(await outside.join(project.id)).toBe('not_found');
    // Their own organization does not help them to a project of this one.
    expect(await outside.join(project.id, other.id)).toBe('not_found');
  });

  test('needs the second factor where the organization does', async () => {
    const member = await addMember(api, org, 'member');
    const page = await Page.open(member);
    await admin.query('UPDATE core.organizations SET require_mfa = true WHERE id = $1', [org.id]);
    expect(await page.join()).toBe('mfa_required');
    expect(await page.join(project.id)).toBe('mfa_required');
    await admin.query('UPDATE identity.sessions SET mfa_verified_at = now() WHERE user_id = $1', [
      member.userId,
    ]);
    const again = await Page.open(member);
    expect(await again.join(project.id)).toBe('ok');
  });

  test('stops at 50 places', async () => {
    const page = await Page.open(owner);
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO core.projects (org_id, key, name, created_by)
       SELECT $1, 'P' || i, 'P', $2 FROM generate_series(1, 51) i RETURNING id`,
      [org.id, owner.userId],
    );
    const answers = await Promise.all(rows.map(({ id }) => page.join(id)));
    expect(answers.filter((answer) => answer === 'ok')).toHaveLength(50);
    expect(answers.at(-1)).toBe('limit_reached');
    expect(await page.leave(rows[0]?.id ?? '')).toBe('ok');
    expect(await page.join(rows[50]?.id ?? '')).toBe('ok');
  });
});

describe('live updates', () => {
  test('reach everyone who has the project open, on every instance, without its content', async () => {
    const member = await addMember(api, org, 'member');
    const [here, there] = [await Page.open(member, one.url), await Page.open(member, two.url)];
    expect(await here.join(project.id)).toBe('ok');
    expect(await there.join(project.id)).toBe('ok');
    const task = await createTask();
    for (const page of [here, there]) {
      expect(await page.hint('task.created', task.id)).toEqual({
        ...{ type: 'task.created', orgId: org.id, projectId: project.id, taskId: task.id, id: task.id },
        ...{ version: task.version, changed: [], actorUserId: owner.userId },
      });
    }
    const started = performance.now();
    const changed = await owner.b.send(
      'PATCH',
      `${base}/tasks/${task.id}`,
      { title: 'Another secret' },
      ifMatch(task.version),
    );
    const hint = await here.hint('task.updated', task.id);
    expect(performance.now() - started).toBeLessThan(1_000);
    expect(hint).toMatchObject({ version: changed.body.version, changed: ['title'] });
    const answer = await owner.b.post(`${base}/tasks/${task.id}/comments`, { body: 'Secret words' });
    const { id } = answer.body as Comment;
    expect(await there.hint('comment.created', id)).toMatchObject({ taskId: task.id });
    expect(JSON.stringify([here.messages, there.messages])).not.toMatch(/secret/i);
  });

  test('stop after leaving', async () => {
    const page = await Page.open(owner);
    const other = await createProject();
    await page.join(project.id);
    await page.join(other.id);
    expect(await page.leave(project.id)).toBe('ok');
    await createTask();
    const { id } = await createTask(other.id);
    await page.hint('task.created', id);
    expect(page.hints).toHaveLength(1);
  });

  test('about a private project reach only those who joined it. Others learn that there was a change', async () => {
    const member = await addMember(api, org, 'member');
    const [inside, outside] = [await Page.open(owner), await Page.open(member)];
    await outside.join();
    const hidden = await createProject({ visibility: 'private' });
    await inside.join(hidden.id);
    const { id } = await createTask(hidden.id);
    await inside.hint('task.created', id);
    await outside.hint('projects.changed', null);
    expect(JSON.stringify(outside.messages)).not.toContain(hidden.id);
    expect(JSON.stringify(outside.messages)).not.toContain(owner.userId);
  });

  test('about notifications reach only the person they are for', async () => {
    const [ann, ben] = [await addMember(api, org, 'member'), await addMember(api, org, 'member')];
    const [hers, his] = [await Page.open(ann), await Page.open(ben, two.url)];
    await Promise.all([hers.join(), his.join()]);
    await owner.b.post(`${base}/projects/${project.id}/tasks`, { title: 'T', assigneeUserId: ann.userId });
    await until(() => hers.hints.some((hint) => hint.type === 'notification.created'));
    const { id } = hers.hints.find((hint) => hint.type === 'notification.created') ?? {};
    expect((await ann.b.get(`${base}/notifications`)).body.data[0].id).toBe(id);
    await ann.b.send('PUT', `${base}/notifications/${id}/read`);
    await hers.hint('notification.read', id ?? '');
    expect(his.hints.filter((hint) => hint.type.startsWith('notification'))).toEqual([]);
  });

  test('about the same task are combined, and very many become one request to read again', async () => {
    const page = await Page.open(owner);
    await page.join(project.id);
    const emit = (n: number, distinct: boolean) =>
      admin.query(
        `INSERT INTO core.outbox_events (org_id, type, aggregate_id, aggregate_version, payload)
         SELECT $1, 'task.updated', CASE WHEN $3 THEN uuidv7() ELSE $2::uuid END, i,
           jsonb_build_object('projectId', $2::uuid, 'changed', jsonb_build_array('field' || i % 2))
         FROM generate_series(1, $4::int) i`,
        [org.id, project.id, distinct, n],
      );
    await emit(40, false);
    await until(() => page.hints.some((hint) => hint.version === 40));
    expect(page.messages.length).toBeLessThanOrEqual(2);
    expect(page.hints.at(-1)?.changed.sort()).toEqual(['field0', 'field1']);

    page.hints.length = 0;
    await emit(100, true); // one batch of the relay
    await until(() => page.hints.length === 100);
    expect(page.resyncs).toEqual([]);
    await emit(1_000, true);
    await until(() => page.resyncs.length > 0);
    expect(page.resyncs[0]).toEqual({ place: { orgId: org.id, projectId: project.id }, withinMs: 2_000 });
  });
});

describe('losing access', () => {
  const member = async (): Promise<{ person: Person; pages: [Page, Page] }> => {
    const person = await addMember(api, org, 'member');
    const pages: [Page, Page] = [await Page.open(person, one.url), await Page.open(person, two.url)];
    return { person, pages };
  };

  /** Checks that these pages were told, and hear nothing more, while the owner still does. */
  const expectSilence = async (pages: Page[], projectId: string, left: (string | null)[]): Promise<void> => {
    for (const page of pages) {
      await until(() => page.left.length >= left.length);
      expect(page.left.map((place) => place.projectId).sort()).toEqual([...left].sort());
      page.hints.length = 0;
    }
    const witness = await Page.open(owner);
    expect(await witness.join(projectId)).toBe('ok');
    const { id } = await createTask(projectId);
    await witness.hint('task.created', id);
    await new Promise((resolve) => setTimeout(resolve, 200));
    for (const page of pages) {
      // Someone who is still in the organization hears that there was some change to its projects.
      const heard = page.hints.filter((hint) => left.includes(null) || hint.projectId === projectId);
      expect(heard).toEqual([]);
      expect(JSON.stringify(page.hints)).not.toContain(id);
    }
  };

  test('to a project, by being taken out of it', async () => {
    const hidden = await createProject({ visibility: 'private' });
    const { person, pages } = await member();
    await joinProject(org, hidden.id, person.userId, 'developer');
    for (const page of pages) {
      expect(await page.join()).toBe('ok');
      expect(await page.join(hidden.id)).toBe('ok');
      expect(await page.join(project.id)).toBe('ok');
    }
    const path = `${base}/projects/${hidden.id}/members/${person.userId}`;
    expect((await owner.b.send('DELETE', path)).status).toBe(200);
    await expectSilence(pages, hidden.id, [hidden.id]);
    // Everything else stays open.
    const { id } = await createTask();
    for (const page of pages) await page.hint('task.created', id);
  });

  test('to a project, by a team that loses it or by it becoming private', async () => {
    const hidden = await createProject({ visibility: 'private' });
    const { person, pages } = await member();
    const team = (await owner.b.post(`${base}/teams`, { name: 'Core' })).body.id as string;
    await owner.b.send('PUT', `${base}/teams/${team}/members/${person.userId}`, {});
    const place = `${base}/projects/${hidden.id}/teams/${team}`;
    expect((await owner.b.send('PUT', place, { roleId: org.roles.developer })).status).toBe(200);
    for (const page of pages) {
      expect(await page.join(hidden.id)).toBe('ok');
      expect(await page.join(project.id)).toBe('ok');
    }
    await owner.b.send('DELETE', `${base}/teams/${team}/members/${person.userId}`);
    await expectSilence(pages, hidden.id, [hidden.id]);
    const { version } = (await owner.b.get(`${base}/projects/${project.id}`)).body as ProjectDetail;
    const change = { visibility: 'private' };
    const changed = await owner.b.send('PATCH', `${base}/projects/${project.id}`, change, ifMatch(version));
    expect(changed.status).toBe(200);
    await expectSilence(pages, project.id, [hidden.id, project.id]);
  });

  test('to the organization, by being removed from it', async () => {
    const { person, pages } = await member();
    for (const page of pages) {
      await page.join();
      await page.join(project.id);
    }
    expect((await owner.b.send('DELETE', `${base}/members/${person.userId}`)).status).toBe(200);
    await expectSilence(pages, project.id, [null, project.id]);
    expect(await pages[0].join()).toBe('not_found');
  });

  test('when the organization starts to require a second factor, or closes', async () => {
    const { pages } = await member();
    const [page] = pages;
    await page.join(project.id);
    const safe = await addMember(api, org, 'owner');
    await admin.query('UPDATE identity.sessions SET mfa_verified_at = now() WHERE user_id = $1', [
      safe.userId,
    ]);
    const watching = await Page.open(safe);
    expect(await watching.join()).toBe('ok');
    const { version } = (await safe.b.get(base)).body as { version: number };
    const mfa = { requireMfa: true };
    const answer = await safe.b.send('PATCH', `${base}/security`, mfa, ifMatch(version));
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    await until(() => page.left.length === 1);
    expect(watching.left).toEqual([]);

    const closed = await safe.b.send('DELETE', base);
    expect(closed.status, JSON.stringify(closed.body)).toBeLessThan(300);
    await until(() => watching.left.length === 1);
  });

  test('between asking to join and joining', async () => {
    const hidden = await createProject({ visibility: 'private' });
    const person = await addMember(api, org, 'member');
    await joinProject(org, hidden.id, person.userId, 'developer');
    const page = await Page.open(person);
    const keeper = one.app.get(AccessKeeper, { strict: false });
    const judge = vi.spyOn(keeper as unknown as { judge: () => Promise<unknown[]> }, 'judge');
    const recheck = vi.spyOn(keeper, 'recheck');
    judge.mockImplementationOnce(async () => {
      // The answer was "yes" when it was read. By the time it is used, the event has come and found nobody.
      await owner.b.send('DELETE', `${base}/projects/${hidden.id}/members/${person.userId}`);
      await until(() => recheck.mock.calls.some(([orgId]) => orgId === org.id));
      return [null];
    });
    expect(await page.join(hidden.id)).toBe('not_found');
    judge.mockRestore();
    recheck.mockRestore();
  });

  test('closes the connections when nobody can say who still has access', async () => {
    const page = await Page.open(owner);
    await page.join(project.id);
    const keeper = one.app.get(AccessKeeper, { strict: false });
    const judge = vi.spyOn(keeper as unknown as { judge: () => Promise<unknown[]> }, 'judge');
    judge.mockRejectedValue(new Error('database down'));
    const reasons: string[] = [];
    page.socket.on('disconnect', (reason) => reasons.push(reason));
    await keeper.recheck(org.id);
    await until(() => reasons.length > 0);
    judge.mockRestore();
    // The browser comes back by itself and has to ask again.
    await until(() => page.socket.connected);
    expect(reasons).toEqual(['transport close']);
    expect(await page.join(project.id)).toBe('ok');
  });

  test('by signing out: the connection ends, and only that one', async () => {
    const person = await addMember(api, org, 'member');
    const other = await signedInAgain(person);
    const [ending, staying] = [await Page.open(person, two.url), await Page.open(other)];
    await Promise.all([ending.join(project.id), staying.join(project.id)]);
    const sessions = (await other.b.get('/v1/me/sessions')).body.data as { id: string; current: boolean }[];
    const session = sessions.find((one) => !one.current);
    const reasons: string[] = [];
    ending.socket.on('disconnect', (reason) => reasons.push(reason));
    expect((await other.b.send('DELETE', `/v1/me/sessions/${session?.id}`)).status).toBeLessThan(300);
    await until(() => reasons.length > 0);
    // "io server disconnect" is what keeps the browser from connecting again.
    expect([ending.ended, reasons]).toEqual([1, ['io server disconnect']]);
    expect([staying.ended, staying.socket.connected]).toEqual([0, true]);
  });

  test('by a sign-out in the moment of connecting', async () => {
    const person = await addMember(api, org, 'member');
    const keeper = one.app.get(AccessKeeper, { strict: false });
    const identify = vi.spyOn(keeper, 'identify');
    identify.mockImplementationOnce(async (token) => {
      identify.mockRestore();
      const visitor = await keeper.identify(token);
      keeper.endSessions([visitor?.sessionId ?? '']);
      return visitor;
    });
    const page = new Page(one.url, person.b.token);
    await until(() => page.ended === 1);
  });

  test('is found by the regular check, even if no event told of it', async () => {
    const [removed, expired, fine] = await Promise.all(
      Array.from({ length: 3 }, () => addMember(api, org, 'member')),
    );
    if (!removed || !expired || !fine) throw new Error('unreachable');
    const pages = await Promise.all([removed, expired, fine].map((person) => Page.open(person)));
    for (const page of pages) expect(await page.join(project.id)).toBe('ok');
    await admin.query(
      `UPDATE core.organization_members SET status = 'suspended' WHERE org_id = $1 AND user_id = $2`,
      [org.id, removed.userId],
    );
    await admin.query('UPDATE identity.sessions SET expires_at = now() WHERE user_id = $1', [expired.userId]);
    await one.app.get(AccessKeeper, { strict: false }).recheckAll();
    await until(() => pages[0]?.left.length === 1 && pages[1]?.ended === 1);
    expect([pages[2]?.left, pages[2]?.socket.connected]).toEqual([[], true]);
  });
});

describe('after a gap', () => {
  test('everyone is asked to read again, and access is checked', async () => {
    const [removed, fine] = [await addMember(api, org, 'member'), await addMember(api, org, 'member')];
    const [lost, kept] = [await Page.open(removed), await Page.open(fine, two.url)];
    await Promise.all([lost.join(project.id), kept.join(project.id)]);
    await admin.query(
      `UPDATE core.organization_members SET status = 'suspended' WHERE org_id = $1 AND user_id = $2`,
      [org.id, removed.userId],
    );
    const redis = connectRedis(urls.cache, logger);
    await until(() => redis.status === 'ready');
    await redis.call('CLIENT', 'KILL', 'TYPE', 'pubsub');
    redis.disconnect();
    await until(() => lost.resyncs.length > 0 && kept.resyncs.length > 0);
    expect(kept.resyncs[0]).toEqual({ place: null, withinMs: 10_000 });
    await until(() => lost.left.length === 1);
    // Both instances listen again.
    const { id } = await createTask();
    await kept.hint('task.created', id);
    expect(kept.left).toEqual([]);
  });

  test('an instance that cannot listen says that it is not ready', async () => {
    const { url } = await startRealtime({
      AUTH_KEYS_URL: keysUrl,
      REDIS_CACHE_URL: 'redis://127.0.0.1:1',
    });
    const answer = await fetch(`${url}/health/ready`);
    expect([answer.status, await answer.json()]).toEqual([
      503,
      { status: 'unavailable', checks: { database: 'up', 'live-updates': 'down' } },
    ]);
  });
});

describe('presence', () => {
  test('shows who has the project or a task open, across instances', async () => {
    const [ann, ben] = [await addMember(api, org, 'member'), await addMember(api, org, 'member')];
    const [hers, his] = [await Page.open(ann, one.url), await Page.open(ben, two.url)];
    const place = { orgId: org.id, projectId: project.id };
    const { id: taskId } = await createTask();
    expect(await hers.look({ ...place, taskId: null })).toBe('not_found'); // join first
    await Promise.all([hers.join(project.id), his.join(project.id)]);
    expect(await hers.look({ ...place, taskId: null })).toBe('ok');
    await until(() => his.present().includes(ann.userId));
    await his.look({ ...place, taskId });
    const both = [ann.userId, `${ben.userId} ${taskId}`].sort();
    await until(() => hers.present().join() === both.join());

    const late = await Page.open(owner);
    await late.join(project.id);
    await until(() => late.present().join() === both.join());

    await his.look({ ...place, taskId: null });
    await until(() => hers.present().join() === [ann.userId, ben.userId].sort().join());
    await his.look(null);
    await until(() => hers.present().join() === ann.userId);
    await his.look({ ...place, taskId });
    await until(() => hers.present().length === 2);
    his.socket.disconnect();
    await until(() => hers.present().join() === ann.userId);
  });

  test('ends with access, and with a process that died', async () => {
    const hidden = await createProject({ visibility: 'private' });
    const person = await addMember(api, org, 'member');
    await joinProject(org, hidden.id, person.userId, 'developer');
    const [theirs, watching] = [await Page.open(person, two.url), await Page.open(owner)];
    await Promise.all([theirs.join(hidden.id), watching.join(hidden.id)]);
    await theirs.look({ orgId: org.id, projectId: hidden.id, taskId: null });
    await until(() => watching.present().length === 1);
    await owner.b.send('DELETE', `${base}/projects/${hidden.id}/members/${person.userId}`);
    await until(() => watching.present().length === 0);

    const redis = connectRedis(urls.cache, logger);
    await until(() => redis.status === 'ready');
    const key = `presence:org/${org.id}/project/${hidden.id}`;
    type Renewing = { renew: () => Promise<void> };
    const tracker = one.app.get<PresenceTracker, Renewing>(PresenceTracker, { strict: false });
    await redis.zadd(key, Date.now() + 700, `${person.userId}/connection`);
    await tracker.renew();
    await until(() => watching.present().length === 1);
    await new Promise((resolve) => setTimeout(resolve, 750));
    await tracker.renew();
    await until(() => watching.present().length === 0);
    redis.disconnect();
  });
});

test('an instance that stops hands its connections over, and browsers come back by themselves', async () => {
  const third = await startRealtime({ AUTH_KEYS_URL: keysUrl });
  const page = await Page.open(owner, third.url);
  const reasons: string[] = [];
  page.socket.on('disconnect', (reason) => reasons.push(reason));
  await third.app.close();
  await until(() => reasons.length > 0);
  expect(reasons).toEqual(['transport close']);
  expect(page.socket.active).toBe(true);
  expect(page.ended).toBe(0);
});

async function signedInAgain({ userId }: Person): Promise<Pick<Person, 'b'>> {
  const session = await admin.query<{ id: string }>(
    `INSERT INTO identity.sessions (user_id, expires_at, authenticated_at)
     VALUES ($1, now() + interval '1 day', now()) RETURNING id`,
    [userId],
  );
  const { b } = await signedIn(api);
  b.token = await api.get(AccessTokens, { strict: false }).sign(userId, session.rows[0]?.id ?? '');
  return { b };
}
