import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { AiUsage, Change, Proposal } from '@saas/contracts';
import { beforeAll, describe, expect, inject, test, vi } from 'vitest';

import { FollowRuns, IndexContent, RemindOfProposal } from '../../src/modules/ai-gateway/index.js';
import { CoreDb } from '../../src/platform/database/core-db.js';
import { deliverOnce } from '../../src/platform/events/consumer-runner.js';
import type { AnyConsumer, DomainEvent } from '../../src/platform/events/event.js';
import type { FakeSource } from './fake-ai.js';
import {
  addMember,
  admin,
  Browser,
  count,
  createOrgWithRoles,
  ifMatch,
  joinProject,
  openCoreDb,
  setLimit,
  startApi,
  startWorker,
  urls,
  type Org,
} from './support.js';

type Person = Awaited<ReturnType<typeof addMember>>;
let app: NestFastifyApplication;
let worker: NestFastifyApplication;
let org: Org;
let base: string;
let owner: Person;
let ana: Person;
const db = openCoreDb();
const [secret = ''] = inject('keys').AI_SERVICE_SECRETS.split(',');

beforeAll(async () => {
  [app, worker] = await Promise.all([startApi(), startWorker()]);
  org = await createOrgWithRoles();
  await Promise.all([setLimit(org.id, 'projects', null), setLimit(org.id, 'seats', null)]);
  await setLimit(org.id, 'ai_credits_per_month', null);
  base = `/v1/orgs/${org.id}`;
  [owner, ana] = await Promise.all([
    addMember(app, org, 'owner', 'Olga'),
    addMember(app, org, 'member', 'Ana'),
  ]);
});

/** Calls like the AI service does: from inside, so without the header that a load balancer adds. */
const internal = async (
  method: 'POST' | 'PUT',
  path: string,
  token: string,
  body: object = {},
  headers: Record<string, string> = {},
): Promise<{ status: number; body: any }> => {
  const answer = await app.inject({
    method,
    url: `/internal/ai/${path}`,
    payload: body,
    headers: { authorization: `Bearer ${token}`, ...headers },
  });
  return { status: answer.statusCode, body: answer.body ? JSON.parse(answer.body) : null };
};
const service = async (path: string, body?: object): Promise<any> =>
  await (await fetch(`${urls.ai}/test/${path}`, { method: 'POST', body: JSON.stringify(body ?? {}) })).json();

/** One field of every item in an answer. */
const each = (list: unknown, field: string): unknown[] =>
  (list as Record<string, unknown>[]).map((item) => item[field]);

const project = async (b: Browser, name: string, fields: object = {}, at = base) =>
  (await b.post(`${at}/projects`, { name, ...fields })).body as { id: string; key: string };
const task = async (b: Browser, projectId: string, title: string, fields: object = {}, at = base) =>
  (await b.post(`${at}/projects/${projectId}/tasks`, { title, ...fields })).body as {
    id: string;
    key: string;
    version: number;
  };
const start = async (person: Person, body: object, at = base) => await person.b.post(`${at}/ai/runs`, body);
/** A run with its token, as if the AI service had begun to work on it. */
const begin = async (person: Person, body: object, inOrg = org): Promise<{ id: string; token: string }> => {
  const started = await start(person, body, `/v1/orgs/${inOrg.id}`);
  expect(started.body, JSON.stringify(started.body)).toMatchObject({ id: expect.any(String) });
  const id = started.body.id as string;
  const { body: grant } = await internal('POST', `orgs/${inOrg.id}/runs/${id}/token`, secret);
  return { id, token: grant.token as string };
};
const end = (runId: string, state: object = {}, orgId = org.id) =>
  internal('PUT', `orgs/${orgId}/runs/${runId}/state`, secret, {
    ...{ status: 'succeeded', costMicros: 0, errorCode: null },
    ...state,
  });
const tool = (token: string, name: string, input: object = {}) =>
  internal('POST', `tools/${name}`, token, input);
const deliver = async (
  name: typeof FollowRuns | typeof IndexContent | typeof RemindOfProposal,
  event: object,
) => {
  await deliverOnce(db, worker.get<AnyConsumer>(name, { strict: false }), {
    ...{ id: randomUUID(), orgId: org.id, aggregateId: org.id, aggregateVersion: null, payload: {} },
    ...{ traceContext: null, occurredAt: new Date().toISOString() },
    ...event,
  } as DomainEvent);
};

describe('credits', () => {
  const counter = async (orgId: string) =>
    (
      await admin.query<{ used: string; reserved: string }>(
        `SELECT used, reserved FROM core.usage_counters WHERE org_id = $1 AND metric = 'ai_credits_per_month'`,
        [orgId],
      )
    ).rows.map(({ used, reserved }) => ({ used: Number(used), reserved: Number(reserved) }))[0];
  const small = async (credits: number, people = 1) => {
    const made = await createOrgWithRoles();
    await setLimit(made.id, 'ai_credits_per_month', credits);
    const members = await Promise.all(Array.from({ length: people }, () => addMember(app, made, 'owner')));
    return { made, at: `/v1/orgs/${made.id}`, members };
  };
  const ask = { feature: 'chat', text: 'Hello' };

  test('are set aside at the start and settled once at the end', async () => {
    const { made, at, members } = await small(120);
    const [person] = members as [Person];
    const { body } = await start(person, ask, at);
    expect(await counter(made.id)).toEqual({ used: 0, reserved: 50 });
    const shown = async () => (await person.b.get(`${at}/ai`)).body.credits as object;
    expect(await shown()).toMatchObject({ used: 0, usedByYou: 0 });
    // 3.1 cents, and every cent that was begun counts. The second report changes nothing.
    await end(body.id as string, { costMicros: 31_000 }, made.id);
    const late = { status: 'failed', costMicros: 90_000, errorCode: 'refused' };
    expect((await end(body.id as string, late, made.id)).status).toBe(200);
    expect(await counter(made.id)).toEqual({ used: 4, reserved: 0 });
    expect((await person.b.get(`${at}/ai`)).body).toMatchObject({ available: true, enabled: true });
    expect(await shown()).toMatchObject({ limit: 120, used: 4, usedByYou: 4, memberLimit: null });
  });

  test.each([
    ['our side', 'unavailable', 0],
    ['the model', 'refused', 7],
  ])('are not used when %s fails, unless it did work', async (_, errorCode, used) => {
    const { made, at, members } = await small(120);
    const { body } = await start(members[0] as Person, ask, at);
    await end(body.id as string, { status: 'failed', costMicros: 70_000, errorCode }, made.id);
    expect(await counter(made.id)).toEqual({ used, reserved: 0 });
  });

  test('cannot be spent twice by requests at the same moment', async () => {
    const { made, at, members } = await small(120, 6);
    const answers = await Promise.all(members.map((person) => start(person, ask, at)));
    // 50 and 50, then the last 20, and then nothing is left until one of them ends.
    expect(answers.map(({ status }) => status).sort()).toEqual([202, 202, 202, 429, 429, 429]);
    expect(await counter(made.id)).toEqual({ used: 0, reserved: 120 });
  });

  test('run out with an answer that says so', async () => {
    const { made, at, members } = await small(52);
    const [person] = members as [Person];
    const { body } = await start(person, ask, at);
    await end(body.id as string, { costMicros: 5_000_000 }, made.id);
    // Never more than was set aside, whatever the AI service reports.
    expect(await counter(made.id)).toEqual({ used: 50, reserved: 0 });
    const refused = await start(person, ask, at);
    expect([refused.status, refused.body.code]).toEqual([403, 'limit_reached']);
  });

  test('can be limited for each person', async () => {
    const { at, members, made } = await small(1_000, 2);
    const [one, two] = members as [Person, Person];
    await one.b.send('PATCH', `${at}/ai`, { memberCreditsPerMonth: 8 }, ifMatch(1));
    const { body } = await start(one, ask, at);
    expect(await counter(made.id)).toEqual({ used: 0, reserved: 8 });
    await end(body.id as string, { costMicros: 60_000 }, made.id);
    expect((await start(one, ask, at)).body.code).toBe('limit_reached');
    expect((await start(two, ask, at)).status).toBe(202);
  });

  test('are free for others while a suggestion waits, and set aside again when the run goes on', async () => {
    const { made, at, members } = await small(60, 2);
    const [one, two] = members as [Person, Person];
    const { key } = await project(one.b, 'Flyer', {}, at);
    const run = await begin(one, ask, made);
    const fields = { description: '', priority: 'none', estimate: null, startDate: null, dueDate: null };
    const more = { ...fields, assigneeId: null, milestone: null, parent: null, after: [] };
    const { body } = await tool(run.token, 'propose_tasks', {
      ...{ callId: 'call_1', summary: 'S', project: key, tasks: [{ ref: 'a', title: 'Print', ...more }] },
    });
    const { proposalId } = body as { proposalId: string };
    const waiting = { status: 'awaiting_approval', costMicros: 25_000 };
    await service(`run/${run.id}`, waiting);
    await end(run.id, waiting, made.id);
    expect(await counter(made.id)).toEqual({ used: 0, reserved: 3 });

    const other = await start(two, ask, at);
    expect(await counter(made.id)).toEqual({ used: 0, reserved: 53 });
    // Everybody sees the same number: what the waiting run cost, and not what is only set aside.
    const shown = async ({ b }: Person) => (await b.get(`${at}/ai`)).body.credits as object;
    expect(await shown(one)).toMatchObject({ used: 3, usedByYou: 3 });
    expect(await shown(two)).toMatchObject({ used: 3, usedByYou: 0 });
    const { people } = (await one.b.get(`${at}/ai/usage`)).body as AiUsage;
    expect(people.map(({ person: { userId }, credits }) => [userId, credits])).toEqual([
      [one.userId, 3],
      [two.userId, 0],
    ]);
    const { changes } = (await one.b.get(`${at}/ai/proposals/${proposalId}`)).body as Proposal;
    const accepted = await one.b.post(`${at}/ai/proposals/${proposalId}/accept`, { changes });
    expect(accepted.status, JSON.stringify(accepted.body)).toBe(200);
    const told = async () => {
      const { decisions } = await service('decisions');
      return (decisions as Record<string, unknown>[]).filter(({ runId }) => runId === run.id);
    };
    const tellAgain = async () => {
      const event = { type: 'ai.proposal_decided', aggregateId: proposalId, orgId: made.id };
      await deliver(FollowRuns, event);
      return (await told()).at(-1);
    };
    // The worker gives it what is left. Being told twice does not take more.
    await expect
      .poll(told, { timeout: 10_000 })
      .toMatchObject([{ status: 'applied', maxCostMicros: 100_000 }]);
    expect(await tellAgain()).toMatchObject({ maxCostMicros: 100_000 });
    expect(await counter(made.id)).toEqual({ used: 0, reserved: 60 });

    // With nothing left, it is told to end.
    await end(run.id, waiting, made.id);
    await end(other.body.id as string, { costMicros: 500_000 }, made.id);
    await setLimit(made.id, 'ai_credits_per_month', 55);
    expect(await tellAgain()).toMatchObject({ maxCostMicros: null });
    expect(await counter(made.id)).toEqual({ used: 53, reserved: 0 });
  });

  test('come back when the AI service cannot be reached, and at most three requests are open', async () => {
    const { made, at, members } = await small(1_000);
    const [person] = members as [Person];
    await service(`broken/${made.id}`, { status: 500 });
    const failed = await start(person, ask, at);
    expect([failed.status, failed.body.code]).toEqual([503, 'unavailable']);
    expect(await counter(made.id)).toEqual({ used: 0, reserved: 0 });
    await service(`broken/${made.id}`, {});
    const answers = await Promise.all(Array.from({ length: 5 }, () => start(person, ask, at)));
    expect(answers.map(({ status }) => status).sort()).toEqual([202, 202, 202, 429, 429]);
  });

  test('are shown by person and purpose to those who manage the assistant', async () => {
    const { at, members, made } = await small(1_000);
    const [person] = members as [Person];
    const { body } = await start(person, { feature: 'search', text: 'Refund rules?' }, at);
    await end(body.id as string, { costMicros: 20_000 }, made.id);
    expect((await person.b.get(`${at}/ai/usage`)).body).toMatchObject({
      people: [{ person: { userId: person.userId }, runs: 1, credits: 2 }],
      features: [{ feature: 'search', runs: 1, credits: 2 }],
    });
  });
});

describe('who a run may work for', () => {
  const chat = { feature: 'chat', text: 'Hi' };
  const renew = (runId: string, orgId = org.id) =>
    internal('POST', `orgs/${orgId}/runs/${runId}/token`, secret);

  test('only our own service gets in, and not through the load balancer', async () => {
    const { id, token } = await begin(ana, chat);
    const path = `orgs/${org.id}/runs/${id}/token`;
    for (const wrong of ['', 'x'.repeat(64), ana.b.token ?? '', token]) {
      expect((await internal('POST', path, wrong)).status).toBe(401);
    }
    const outside = { 'x-forwarded-for': '203.0.113.1' };
    expect((await internal('POST', path, secret, {}, outside)).status).toBe(404);
    expect((await internal('POST', 'tools/list_projects', token, {}, outside)).status).toBe(404);
    await end(id);
  });

  test('a run token opens nothing but its own tools, and other tokens do not open those', async () => {
    const { id, token } = await begin(ana, { feature: 'next_actions' });
    const visitor = new Browser(app);
    visitor.token = token;
    expect((await visitor.get(`${base}/projects`)).status).toBe(401);
    expect((await visitor.get('/v1/me')).status).toBe(401);
    for (const wrong of ['', secret, ana.b.token ?? '']) {
      expect((await tool(wrong, 'my_facts')).status).toBe(401);
    }
    expect((await tool(token, 'my_facts')).status).toBe(200);
    expect((await tool(token, 'list_projects')).status).toBe(403);
    expect((await tool(token, 'propose_tasks', {})).status).toBe(403);
    await end(id);
  });

  test('losing access stops it: removed, suspended, assistant off, project closed, or cancelled', async () => {
    const db = (query: string) => (_: Person, __: Person, id: string) => admin.query(query, [id]);
    const reasons: [string, (boss: Person, person: Person, id: string) => Promise<unknown>, number][] = [
      ['removed', (boss, { userId }, id) => boss.b.send('DELETE', `/v1/orgs/${id}/members/${userId}`), 403],
      ['off', db('UPDATE core.organizations SET ai_enabled = false WHERE id = $1'), 403],
      ['suspended', db(`UPDATE core.organizations SET status = 'suspended' WHERE id = $1`), 403],
      ['hidden', db(`UPDATE core.projects SET visibility = 'private' WHERE org_id = $1`), 404],
    ];
    await Promise.all(
      reasons.map(async ([name, change, status]) => {
        const made = await createOrgWithRoles();
        const boss = await addMember(app, made, 'owner');
        const person = await addMember(app, made, 'member');
        const { id: projectId } = await project(boss.b, 'P', {}, `/v1/orgs/${made.id}`);
        const { id } = await begin(person, { feature: 'delay_analysis', projectId }, made);
        expect((await renew(id, made.id)).status, name).toBe(200);
        await change(boss, person, made.id);
        expect((await renew(id, made.id)).status, name).toBe(status);
      }),
    );
    const { id } = await begin(ana, chat);
    expect((await ana.b.post(`${base}/ai/runs/${id}/cancel`)).status).toBe(202);
    expect((await renew(id)).status).toBe(409);
    expect((await renew(randomUUID())).status).toBe(404);
  });

  test('conversations and requests of others do not exist, even for the owner', async () => {
    const { body } = await start(ana, chat);
    const { id, conversationId } = body as { id: string; conversationId: string };
    expect((await ana.b.get(`${base}/ai/conversations/${conversationId}`)).body.runs).toMatchObject([{ id }]);
    expect((await owner.b.get(`${base}/ai/conversations/${conversationId}`)).status).toBe(404);
    expect((await owner.b.post(`${base}/ai/runs/${id}/cancel`)).status).toBe(404);
    expect((await owner.b.send('DELETE', `${base}/ai/conversations/${conversationId}`)).status).toBe(404);
    expect((await ana.b.send('DELETE', `${base}/ai/conversations/${conversationId}`)).status).toBe(200);
    await end(id);
  });

  test('someone who may only read a project cannot ask for changes to it', async () => {
    const { id: projectId } = await project(owner.b, 'Read only');
    const asked = (feature: string) =>
      start(ana, { feature, projectId, ...(feature === 'planning' && { text: 'x' }) });
    expect((await asked('planning')).status).toBe(403);
    expect((await asked('prioritization')).status).toBe(403);
    const { status, body } = await asked('delay_analysis');
    expect(status).toBe(202);
    await end(body.id as string);
  });
});

describe('what the assistant can read', () => {
  test('is what the person can open, now and not at the start', async () => {
    const [open, hidden] = await Promise.all([
      project(owner.b, 'Open house', { key: 'OPEN' }),
      project(owner.b, 'Secret house', { key: 'SECRET', visibility: 'private' }),
    ]);
    const [seen, unseen] = await Promise.all([
      task(owner.b, open.id, 'Paint the walls blue'),
      task(owner.b, hidden.id, 'Paint the vault blue'),
    ]);
    const blocked = await owner.b.send('PUT', `${base}/tasks/${seen.id}/blockers/${unseen.id}`);
    expect(blocked.status, JSON.stringify(blocked.body)).toBe(200);
    const { id, token } = await begin(ana, { feature: 'chat', text: 'Hi' });

    const { projects } = (await tool(token, 'list_projects', { words: 'house' })).body;
    expect(projects).toEqual([expect.objectContaining({ key: 'OPEN', openTasks: 1, lead: 'Olga' })]);
    expect((await tool(token, 'get_project', { project: 'SECRET' })).status).toBe(404);
    expect((await tool(token, 'get_task', { task: unseen.key })).status).toBe(404);
    expect((await tool(token, 'search_tasks', { project: 'SECRET' })).status).toBe(404);
    const found = (await tool(token, 'search_tasks', { words: 'paint' })).body;
    expect(found).toMatchObject({ found: 1, tasks: [{ key: seen.key }] });
    // Not even that something it cannot see holds it up.
    expect(found.tasks[0]).not.toHaveProperty('openBlockers');
    expect((await tool(token, 'get_task', { task: seen.key })).body.waitsFor).toEqual([]);
    expect((await tool(token, 'search_knowledge/scope')).body.projectIds).not.toContain(hidden.id);
    const [said, whispered] = await Promise.all(
      [seen, unseen].map(async ({ id: taskId }) => {
        const { body } = await owner.b.post(`${base}/tasks/${taskId}/comments`, { body: 'Use a roller' });
        return body.id as string;
      }),
    );
    const as = (type: string, ...ids: unknown[]) => ids.map((one) => ({ type, id: one }));
    const checked = await tool(token, 'search_knowledge/sources', {
      sources: [
        ...as('project', open.id, hidden.id),
        ...as('task', seen.id, unseen.id),
        ...as('comment', said, whispered),
      ],
    });
    expect(each(checked.body.sources, 'id').sort()).toEqual([open.id, seen.id, said].sort());
    const report = await begin(ana, { feature: 'delay_analysis', projectId: open.id });
    const { openTasks } = (await tool(report.token, 'project_facts', { days: 7 })).body;
    expect(openTasks).toEqual([expect.objectContaining({ key: seen.key })]);
    expect(openTasks[0]).not.toHaveProperty('blockedBy');
    await end(report.id);

    await joinProject(org, hidden.id, ana.userId, 'project_viewer');
    expect((await tool(token, 'get_task', { task: unseen.key })).status).toBe(200);
    await admin.query('DELETE FROM core.project_members WHERE project_id = $1 AND user_id = $2', [
      hidden.id,
      ana.userId,
    ]);
    expect((await tool(token, 'get_task', { task: unseen.key })).status).toBe(404);
    await end(id);
  });

  test('is one project when it was asked about one', async () => {
    const [one, two] = await Promise.all([project(ana.b, 'One'), project(ana.b, 'Two')]);
    const elsewhere = await task(ana.b, two.id, 'Elsewhere');
    const { id, token } = await begin(ana, { feature: 'planning', projectId: one.id, text: 'Plan it' });
    expect((await tool(token, 'list_projects')).body.projects).toHaveLength(1);
    expect((await tool(token, 'get_project', { project: two.key })).status).toBe(403);
    expect((await tool(token, 'get_task', { task: elsewhere.key })).status).toBe(403);
    expect((await tool(token, 'search_tasks', { words: 'elsewhere' })).body.tasks).toEqual([]);
    expect((await tool(token, 'search_knowledge/scope')).body.projectIds).toEqual([one.id]);
    await end(id);
  });

  test('describes a task and a project in few words', async () => {
    const { id: projectId, key } = await project(ana.b, 'Shop');
    const milestone = (await ana.b.post(`${base}/projects/${projectId}/milestones`, { name: 'Beta' })).body;
    const first = await task(ana.b, projectId, 'Design', { assigneeUserId: ana.userId, priority: 'high' });
    const second = await task(ana.b, projectId, 'Build', {
      milestoneId: milestone.id,
      dueDate: '2027-01-15',
    });
    await ana.b.send('PUT', `${base}/tasks/${second.id}/blockers/${first.id}`);
    await ana.b.post(`${base}/tasks/${second.id}/comments`, { body: 'Use the new logo' });
    for (const [name, status] of [
      ['logo.svg', 'clean'],
      ['not-checked-yet.svg', 'pending'],
    ]) {
      await admin.query(
        `INSERT INTO core.attachments (org_id, task_id, uploaded_by, file_name, content_type, size_bytes, storage_key, scan_status)
         VALUES ($1::uuid, $2, $3, $4, 'image/svg+xml', 1, 'org/' || $1 || '/' || gen_random_uuid(), $5)`,
        [org.id, second.id, ana.userId, name, status],
      );
    }
    const { id, token } = await begin(ana, { feature: 'chat', text: 'Hi' });
    expect((await tool(token, 'get_task', { task: second.key.toLowerCase() })).body).toMatchObject({
      key: second.key,
      milestone: 'Beta',
      dueDate: '2027-01-15',
      openBlockers: 1,
      waitsFor: [{ key: first.key, title: 'Design', assignee: 'Ana' }],
      latestComments: [{ author: 'Ana', text: 'Use the new logo' }],
      files: ['logo.svg'],
    });
    expect((await tool(token, 'get_project', { project: key })).body).toMatchObject({
      milestones: [{ id: milestone.id, name: 'Beta', openTasks: 1 }],
      people: [{ id: ana.userId, name: 'Ana', openTasks: 1 }],
      youMay: { createTasks: true, createMilestones: true },
    });
    const search = async (input: object) =>
      each((await tool(token, 'search_tasks', { project: key, ...input })).body.tasks, 'key');
    expect(await search({ blocked: true })).toEqual([second.key]);
    expect(await search({ assignee: 'ana' })).toEqual([first.key]);
    expect(await search({ assignee: 'me' })).toEqual([first.key]);
    expect(await search({ assignee: 'none' })).toEqual([second.key]);
    expect(await search({ priority: 'high' })).toEqual([first.key]);
    expect(await search({ dueTo: '2027-01-31' })).toEqual([second.key]);
    expect(await search({ dueFrom: '2027-01-16' })).toEqual([]);
    expect(await search({ state: 'closed' })).toEqual([]);
    expect((await tool(token, 'search_tasks', { assignee: 'Nobody Such' })).status).toBe(422);
    // Both Ana and Olga have an "a". The model has to say whom it means.
    const several = await tool(token, 'search_tasks', { assignee: 'a' });
    expect([several.status, several.body.detail]).toEqual([422, expect.stringContaining(owner.userId)]);
    expect((await tool(token, 'search_tasks', { sql: 'drop' })).status).toBe(400);
    await end(id);
  });

  test('gives figures that the database counted', async () => {
    const { id: projectId } = await project(ana.b, 'Figures');
    const day = (offset: number) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
    const beta = (
      await ana.b.post(`${base}/projects/${projectId}/milestones`, { name: 'Beta', dueDate: day(3) })
    ).body as { id: string };
    const [late, waiting, done] = [
      await task(ana.b, projectId, 'Late', {
        dueDate: day(-4),
        milestoneId: beta.id,
        assigneeUserId: ana.userId,
      }),
      await task(ana.b, projectId, 'Waiting', { milestoneId: beta.id, priority: 'urgent' }),
      await task(ana.b, projectId, 'Done'),
    ];
    await ana.b.send('PUT', `${base}/tasks/${waiting.id}/blockers/${late.id}`);
    const { data: statuses } = (await ana.b.get(`${base}/projects/${projectId}/statuses`)).body;
    const closed = (statuses as { id: string; category: string }[]).find((one) => one.category === 'done');
    await ana.b.post(`${base}/tasks/${done.id}/move`, { statusId: closed?.id });

    const { id, token } = await begin(ana, { feature: 'delay_analysis', projectId });
    const { status, body } = await tool(token, 'project_facts', { days: 7 });
    expect(status, JSON.stringify(body)).toBe(200);
    expect(body).toMatchObject({
      counts: { open: 2, done: 1, overdue: 1, withoutAssignee: 1, withoutDueDate: 1 },
      lastDays: { days: 7, created: 3, done: 1, createdInPeriodBefore: 0, doneInPeriodBefore: 0 },
      donePerWeek: [0, 0, 0, 0, 0, 0, 0, 1],
      // Two open tasks at one in four weeks.
      milestones: [{ name: 'Beta', open: 2, expected: day(56), daysLate: 53 }],
      openTasks: [
        { key: late.key, daysLate: 4, holdsUp: 1 },
        { key: waiting.key, priority: 'urgent', blockedBy: [late.key] },
      ],
      done: [{ key: done.key }],
    });
    // Who finished how much is nobody's business here.
    expect(body.done[0]).not.toHaveProperty('assignee');
    await end(id);

    const mine = await begin(ana, { feature: 'next_actions' });
    const facts = (await tool(mine.token, 'my_facts')).body;
    expect(facts.yourOpenTasks[0]).toMatchObject({ key: late.key, daysLate: 4 });
    expect(facts.importantTasksWithoutAssignee).toEqual([expect.objectContaining({ key: waiting.key })]);
    await end(mine.id);
  });

  test('waits in the line for heavy work where it means reading thousands of tasks', async () => {
    const { id: projectId } = await project(ana.b, 'Large');
    for (const [request, name, input] of [
      [{ feature: 'delay_analysis', projectId }, 'project_facts', { days: 7 }],
      [{ feature: 'chat', text: 'Hi' }, 'search_tasks', {}],
    ] as const) {
      const { id, token } = await begin(ana, request);
      const tenant = vi.spyOn(app.get(CoreDb, { strict: false }), 'tenant');
      expect((await tool(token, name, input)).status).toBe(200);
      expect(
        tenant.mock.calls.some(([, , options]) => options?.heavy),
        name,
      ).toBe(true);
      tenant.mockRestore();
      await end(id);
    }
  });
});

describe('suggestions', () => {
  const item = (ref: string, fields: object = {}) => ({
    ...{ ref, title: ref.toUpperCase(), description: '', priority: 'none', estimate: null, startDate: null },
    ...{ dueDate: null, assigneeId: null, milestone: null, parent: null, after: [] },
    ...fields,
  });
  const change = (key: string, fields: object = {}) => ({
    ...{
      task: key,
      priority: null,
      startDate: null,
      dueDate: null,
      assigneeId: null,
      estimate: null,
      reason: '',
    },
    ...fields,
  });
  const suggest = async (person: Person, kind: string, projectId: string, input: object) => {
    const feature = {
      propose_plan: 'planning',
      propose_tasks: 'task_generation',
      propose_updates: 'prioritization',
    }[kind];
    const run = await begin(person, { feature, projectId, ...(kind !== 'propose_updates' && { text: 'x' }) });
    const send = (more: object = {}) =>
      tool(run.token, kind, { callId: 'call_1', summary: 'S', ...input, ...more });
    return { run, send, answer: await send() };
  };
  const read = async (person: Person, id: string) =>
    (await person.b.get(`${base}/ai/proposals/${id}`)).body as Proposal;
  const decide = (person: Person, id: string, changes?: Change[]) =>
    person.b.post(`${base}/ai/proposals/${id}/${changes ? 'accept' : 'reject'}`, changes ? { changes } : {});
  /** What the worker tells the AI service about the decision, in words that the model reads. */
  const told = (runId: string) =>
    vi.waitFor(
      async () => {
        const { decisions } = await service(`run/${runId}`);
        const decision = (decisions as { runId: string; status: string; text: string }[]).find(
          (one) => one.runId === runId,
        );
        if (!decision) throw new Error('nothing said yet');
        return decision;
      },
      { timeout: 10_000 },
    );

  test('change nothing until accepted, and then everything in the right order', async () => {
    const { id: projectId, key } = await project(ana.b, 'Planned');
    const existing = await task(ana.b, projectId, 'Kick-off');
    const { run, send, answer } = await suggest(ana, 'propose_plan', projectId, {
      project: key,
      milestones: [{ ref: 'm1', name: 'Beta', description: '', dueDate: '2027-02-01' }],
      tasks: [
        // Written before what it depends on, on purpose.
        item('sub', { parent: 'build' }),
        item('build', { milestone: 'm1', after: ['design', existing.key], assigneeId: ana.userId }),
        item('design', { priority: 'high', dueDate: '2027-01-10' }),
      ],
    });
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    const { proposalId } = answer.body as { proposalId: string };
    expect((await send()).body).toEqual({ proposalId }); // the same call, repeated after a crash
    expect((await ana.b.get(`${base}/tasks?projectId=${projectId}`)).body.data).toHaveLength(1);

    const proposal = await read(ana, proposalId);
    expect(proposal).toMatchObject({
      status: 'pending',
      tasks: [{ key: existing.key }],
      people: [{ displayName: 'Ana' }],
    });
    // Two clicks at the same moment.
    const answers = await Promise.all([1, 2].map(() => decide(ana, proposalId, proposal.changes)));
    for (const one of answers) expect(one.status, JSON.stringify(one.body)).toBe(200);
    expect(answers[0]?.body).toEqual(answers[1]?.body);
    const { data } = (await ana.b.get(`${base}/tasks?projectId=${projectId}`)).body;
    expect(data).toHaveLength(4);
    const build = (data as { id: string; title: string }[]).find((one) => one.title === 'BUILD');
    const detail = (await ana.b.get(`${base}/tasks/${build?.id}`)).body;
    expect(each(detail.blockedBy, 'title').sort()).toEqual(['DESIGN', 'Kick-off']);
    // Both links at once. A large plan has two thousand, and one by one they kept the board locked for 25 seconds.
    expect(
      await count(`core.outbox_events WHERE aggregate_id = $1 AND type = 'task.updated'`, [build?.id]),
    ).toBe(1);
    expect(detail).toMatchObject({ assignee: { userId: ana.userId }, subtasks: { total: 1 } });
    expect(detail.milestoneId).not.toBeNull();
    const { data: history } = (await ana.b.get(`${base}/tasks/${build?.id}/activity`)).body;
    expect(JSON.stringify(history)).toContain('ai');
    expect(
      await count(`core.audit_logs WHERE target_id = $1 AND action = 'ai_proposal.accepted'`, [proposalId]),
    ).toBe(1);

    expect(await told(run.id)).toMatchObject({
      ...{ proposalId, status: 'applied' },
      text: expect.stringContaining(`design is now ${key}-`),
    });
    await end(run.id);
  });

  test('can be turned down, which changes nothing and is the end of it', async () => {
    const { id: projectId, key } = await project(ana.b, 'Unwanted');
    const { run, answer } = await suggest(ana, 'propose_tasks', projectId, {
      project: key,
      tasks: [item('a')],
    });
    const { proposalId } = answer.body as { proposalId: string };
    const { changes } = await read(ana, proposalId);
    // Clicking twice does no harm.
    for (let i = 0; i < 2; i++) expect((await decide(ana, proposalId)).body.status).toBe('rejected');
    expect((await decide(ana, proposalId, changes)).body.code).toBe('rule_violated');
    expect((await ana.b.get(`${base}/tasks?projectId=${projectId}`)).body.data).toEqual([]);
    expect((await told(run.id)).text).toMatch(/rejected these suggestions/);
    await end(run.id);
  });

  test('that make no sense are explained to the model, and none is kept', async () => {
    const { id: projectId, key } = await project(ana.b, 'Nonsense');
    const outsider = await addMember(app, await createOrgWithRoles(), 'owner');
    const wrong: [string, object, RegExp][] = [
      ['a task that does not exist', { after: [`${key}-99`] }, /no task/i],
      ['itself', { after: ['a'] }, /wait for each other/i],
      ['a parent that is not there', { parent: 'zzz' }, /no task/i],
      ['a person from elsewhere', { assigneeId: outsider.userId }, /cannot open/i],
      ['dates in the wrong order', { startDate: '2027-02-01', dueDate: '2027-01-01' }, /before/i],
      ['no title', { title: ' ' }, /./],
    ];
    for (const [name, fields, message] of wrong) {
      const { run, answer } = await suggest(ana, 'propose_tasks', projectId, {
        project: key,
        tasks: [item('a', fields)],
      });
      expect([answer.status, answer.body.code], name).toEqual([400, 'validation_failed']);
      expect(JSON.stringify(answer.body.errors), name).toMatch(message);
      expect(await count('core.ai_proposals WHERE run_id = $1', [run.id])).toBe(0);
      await end(run.id);
    }
  });

  test('can be edited and shortened, and are refused as a whole when one part is', async () => {
    const { id: projectId, key } = await project(ana.b, 'Edited');
    const { run, answer } = await suggest(ana, 'propose_tasks', projectId, {
      project: key,
      tasks: [item('a'), item('b'), item('c', { after: ['b'] })],
    });
    const { proposalId } = answer.body as { proposalId: string };
    const { changes } = await read(ana, proposalId);
    const [a, b, c] = changes as [Change, Change, Change];
    // c still waits for b, which was left out.
    expect((await decide(ana, proposalId, [a, c])).status).toBe(400);
    const stranger = { ...a, assigneeUserId: randomUUID() } as Change;
    const refused = await decide(ana, proposalId, [b, stranger]);
    expect(refused.status).toBe(422);
    expect(refused.body.errors).toEqual([{ path: 'changes.1', message: expect.any(String) }]);
    expect((await ana.b.get(`${base}/tasks?projectId=${projectId}`)).body.data).toEqual([]);
    const kept = await decide(ana, proposalId, [{ ...a, title: 'My own words' } as Change]);
    expect(kept.body).toMatchObject({ status: 'applied', outcome: { created: [{ title: 'My own words' }] } });
    expect((await decide(ana, proposalId)).body.code).toBe('rule_violated');
    await end(run.id);
  });

  test('to change a task are made when accepted, but not over what someone did meanwhile', async () => {
    const { id: projectId, key } = await project(ana.b, 'Changed');
    const one = await task(ana.b, projectId, 'One');
    const { run, answer } = await suggest(ana, 'propose_updates', projectId, {
      project: key,
      updates: [change(one.key, { priority: 'urgent', reason: 'It holds up the rest' })],
    });
    const { proposalId } = answer.body as { proposalId: string };
    await ana.b.send('PATCH', `${base}/tasks/${one.id}`, { priority: 'low' }, ifMatch(one.version));
    const { changes } = await read(ana, proposalId);
    const refused = await decide(ana, proposalId, changes);
    expect([refused.status, refused.body.code]).toEqual([412, 'version_conflict']);
    expect(refused.body.errors[0].message).toMatch(/changed this task/);
    expect((await ana.b.get(`${base}/tasks/${one.id}`)).body.priority).toBe('low');
    await end(run.id);

    const wanted = { priority: 'urgent', dueDate: '2027-03-01' };
    const again = await suggest(ana, 'propose_updates', projectId, {
      project: key,
      updates: [change(one.key, { ...wanted, assigneeId: ana.userId })],
    });
    const { proposalId: second } = again.answer.body as { proposalId: string };
    const made = await decide(ana, second, (await read(ana, second)).changes);
    expect(made.body).toMatchObject({
      status: 'applied',
      outcome: { created: [], updated: [{ key: one.key, title: 'One' }] },
    });
    expect((await ana.b.get(`${base}/tasks/${one.id}`)).body).toMatchObject({
      ...wanted,
      assignee: { userId: ana.userId },
    });
    expect((await told(again.run.id)).text).toContain(`Changed:\n- ${one.key} One`);
    await end(again.run.id);
  });

  test('belong to one person, who must still have the right to make the changes', async () => {
    const { id: projectId, key } = await project(owner.b, 'Rights');
    await joinProject(org, projectId, ana.userId, 'project_manager');
    const { run, answer } = await suggest(ana, 'propose_tasks', projectId, {
      project: key,
      tasks: [item('a')],
    });
    const { proposalId } = answer.body as { proposalId: string };
    const { changes } = await read(ana, proposalId);
    expect((await owner.b.get(`${base}/ai/proposals/${proposalId}`)).status).toBe(404);
    expect((await decide(owner, proposalId, changes)).status).toBe(404);
    await joinProject(org, projectId, ana.userId, 'project_viewer');
    expect((await decide(ana, proposalId, changes)).status).toBe(403);
    expect((await ana.b.get(`${base}/tasks?projectId=${projectId}`)).body.data).toEqual([]);
    // Without the right to assign or to plan milestones, the model is told before anyone sees the suggestion.
    const permissions = ['project.read', 'task.create'];
    const { id: roleId } = (await owner.b.post(`${base}/roles`, { scope: 'project', name: 'W', permissions }))
      .body as { id: string };
    await owner.b.send('PUT', `${base}/projects/${projectId}/members/${ana.userId}`, { roleId });
    const beyond = [
      await suggest(ana, 'propose_tasks', projectId, {
        project: key,
        tasks: [item('a', { assigneeId: ana.userId })],
      }),
      await suggest(ana, 'propose_plan', projectId, {
        project: key,
        milestones: [{ ref: 'm1', name: 'Beta', description: '', dueDate: null }],
        tasks: [item('a')],
      }),
    ];
    expect(beyond.map((one) => one.answer.status)).toEqual([403, 403]);
    for (const { id } of [run, ...beyond.map((one) => one.run)]) await end(id);
  });

  test('end with their run, are too late after a week, and wait with a reminder', async () => {
    const { id: projectId, key } = await project(ana.b, 'Waiting');
    const waiting = await suggest(ana, 'propose_tasks', projectId, { project: key, tasks: [item('a')] });
    const { proposalId } = waiting.answer.body as { proposalId: string };
    await end(waiting.run.id, { status: 'awaiting_approval' });
    const remind = () =>
      deliver(RemindOfProposal, {
        type: 'ai.run_changed',
        aggregateId: waiting.run.id,
        payload: { status: 'awaiting_approval', recipientUserId: ana.userId },
      });
    await remind();
    await vi.waitFor(
      async () => {
        const { data } = (await ana.b.get(`${base}/notifications`)).body;
        expect(data).toContainEqual(expect.objectContaining({ type: 'ai.proposal_waiting' }));
      },
      { timeout: 10_000 },
    );
    await admin.query(`UPDATE core.ai_proposals SET expires_at = now() WHERE id = $1`, [proposalId]);
    const { status, changes } = await read(ana, proposalId);
    expect(status).toBe('expired');
    expect((await decide(ana, proposalId, changes)).body.code).toBe('rule_violated');

    const second = await suggest(ana, 'propose_tasks', projectId, { project: key, tasks: [item('a')] });
    await ana.b.post(`${base}/ai/runs/${second.run.id}/cancel`);
    expect((await read(ana, second.answer.body.proposalId as string)).status).toBe('expired');
    const before = await count(`core.outbox_events WHERE type = 'ai.proposal_waiting' AND org_id = $1`, [
      org.id,
    ]);
    await deliver(RemindOfProposal, {
      type: 'ai.run_changed',
      aggregateId: second.run.id,
      payload: { status: 'awaiting_approval', recipientUserId: ana.userId },
    });
    expect(
      await count(`core.outbox_events WHERE type = 'ai.proposal_waiting' AND org_id = $1`, [org.id]),
    ).toBe(before);
    await end(waiting.run.id, { status: 'cancelled' });
  });
});

describe('staying in step with the AI service', () => {
  test('deleting a conversation stops what still runs in it', async () => {
    const started = await start(ana, { feature: 'chat', text: 'Never mind' });
    const { id, conversationId } = started.body as { id: string; conversationId: string };
    const path = `${base}/ai/conversations/${conversationId}`;
    expect((await ana.b.send('DELETE', path)).status).toBe(200);
    expect((await ana.b.get(path)).status).toBe(404);
    const { rows } = await admin.query('SELECT status, used_credits FROM core.ai_requests WHERE id = $1', [
      id,
    ]);
    expect(rows).toEqual([{ status: 'cancelled', used_credits: 0 }]);
  });

  test('a run that went quiet is asked about, and one that is gone has failed', async () => {
    const [known, lost] = await Promise.all([
      begin(ana, { feature: 'chat', text: 'One' }),
      begin(ana, { feature: 'chat', text: 'Two' }),
    ]);
    await service(`run/${known.id}`, { status: 'succeeded', costMicros: 12_000 });
    await deliver(FollowRuns, { type: 'ai.check_due', aggregateId: known.id });
    const state = async (id: string) =>
      (
        await admin.query<object>(
          'SELECT status, used_credits, error_code FROM core.ai_requests WHERE id = $1',
          [id],
        )
      ).rows[0];
    expect(await state(known.id)).toEqual({ status: 'succeeded', used_credits: 2, error_code: null });
    await service(`forget/${lost.id}`);
    await deliver(FollowRuns, { type: 'ai.check_due', aggregateId: lost.id });
    expect(await state(lost.id)).toEqual({ status: 'failed', used_credits: 0, error_code: 'unavailable' });
  });
});

describe('the search index', () => {
  const sourcesOf = async (orgId = org.id): Promise<FakeSource[]> =>
    (await service(`sources/${orgId}`)).sources as FakeSource[];
  const indexed = async (id: string, orgId = org.id) =>
    (await sourcesOf(orgId)).find((source) => source.id === id);
  const eventually = (check: () => Promise<unknown>) => vi.waitFor(check, { timeout: 15_000, interval: 100 });

  test('follows tasks, comments and projects, and forgets what was deleted', async () => {
    const { id: projectId, key } = await project(ana.b, 'Indexed', { description: 'All about cheese' });
    const one = await task(ana.b, projectId, 'Gouda', { description: 'Round' });
    const { id: commentId } = (await ana.b.post(`${base}/tasks/${one.id}/comments`, { body: 'With holes?' }))
      .body;
    await eventually(async () => {
      expect(await indexed(projectId)).toMatchObject({ title: `${key} Indexed`, text: 'All about cheese' });
      expect(await indexed(one.id)).toMatchObject({ title: `${one.key} Gouda`, text: 'Round', projectId });
      expect(await indexed(commentId as string)).toMatchObject({ parentId: one.id, text: 'With holes?' });
    });
    const { version } = (await ana.b.get(`${base}/tasks/${one.id}`)).body;
    await ana.b.send(
      'PATCH',
      `${base}/tasks/${one.id}`,
      { description: 'Square' },
      ifMatch(version as number),
    );
    await eventually(async () => {
      expect((await indexed(one.id))?.text).toBe('Square');
    });
    const writes = (await indexed(one.id))?.writes;
    await deliver(IndexContent, {
      type: 'task.updated',
      aggregateId: one.id,
      payload: { changed: ['priority'] },
    });
    expect((await indexed(one.id))?.writes).toBe(writes);

    await ana.b.send('DELETE', `${base}/tasks/${one.id}`);
    await eventually(async () => {
      expect([await indexed(one.id), await indexed(commentId as string)]).toEqual([undefined, undefined]);
    });
    // An event that comes late does not bring it back.
    await deliver(IndexContent, { type: 'comment.created', aggregateId: commentId });
    expect(await indexed(commentId as string)).toBeUndefined();
    await ana.b.send('DELETE', `${base}/projects/${projectId}`);
    await eventually(async () => {
      expect(await indexed(projectId)).toBeUndefined();
    });
  });

  test('is filled from the start for an organization that is new to it, and emptied when the assistant is off', async () => {
    const made = await createOrgWithRoles();
    const at = `/v1/orgs/${made.id}`;
    const boss = await addMember(app, made, 'owner');
    const { id: projectId } = await project(boss.b, 'Old', {}, at);
    // Straight into the database, so that no event tells about them. More than one page.
    await admin.query(
      `INSERT INTO core.tasks (org_id, project_id, number, title, status_id, rank, created_by)
       SELECT $1, $2, n, 'Old ' || n, (SELECT id FROM core.workflow_statuses WHERE project_id = $2 LIMIT 1),
         'a' || n, $3 FROM generate_series(1001, 1060) n`,
      [made.id, projectId, boss.userId],
    );
    await admin.query(`INSERT INTO core.ai_indexing (org_id) VALUES ($1)`, [made.id]);
    await admin.query(
      `INSERT INTO core.outbox_events (org_id, type, aggregate_id, payload) VALUES ($1, 'ai.indexing_due', $1, '{}')`,
      [made.id],
    );
    await eventually(async () => {
      expect(await count('core.ai_indexing WHERE org_id = $1 AND finished_at IS NOT NULL', [made.id])).toBe(
        1,
      );
      expect((await sourcesOf(made.id)).filter((source) => source.type === 'task')).toHaveLength(60);
    });

    const { version } = (await boss.b.get(at)).body;
    await boss.b.send('PATCH', `${at}/ai`, { enabled: false }, ifMatch(version as number));
    await eventually(async () => {
      expect(await sourcesOf(made.id)).toEqual([]);
    });
    expect(await count('core.ai_indexing WHERE org_id = $1', [made.id])).toBe(0);
    await task(boss.b, projectId, 'New', {}, at);
    await deliver(IndexContent, { orgId: made.id, type: 'project.updated', aggregateId: projectId });
    expect(await sourcesOf(made.id)).toEqual([]);
    expect((await start(boss, { feature: 'chat', text: 'Hi' }, at)).body.code).toBe('rule_violated');
  });

  test('waits as long as it is told to, without giving up', async () => {
    const made = await createOrgWithRoles();
    await service(`broken/${made.id}`, { status: 429, wait: 7 });
    const event = { orgId: made.id, type: 'task.deleted', aggregateId: randomUUID() };
    await expect(deliver(IndexContent, event)).rejects.toMatchObject({ retryAfterSeconds: 7 });
  });
});

test('notes for the assistant can be read by everyone and changed by those who manage it', async () => {
  const added = (await owner.b.post(`${base}/ai/preferences`, { content: 'Sprints last two weeks' })).body;
  expect((await ana.b.get(`${base}/ai/preferences`)).body.data).toContainEqual(added);
  const { id } = added as { id: string };
  const put = await owner.b.send('PUT', `${base}/ai/preferences/${id}`, { content: 'Three weeks' });
  expect(put.body.content).toBe('Three weeks');
  expect((await owner.b.send('DELETE', `${base}/ai/preferences/${id}`)).status).toBe(200);
  expect(await count(`core.audit_logs WHERE target_type = 'ai_preference' AND target_id = $1`, [id])).toBe(3);
});
