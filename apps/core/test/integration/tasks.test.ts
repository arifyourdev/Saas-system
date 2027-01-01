import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type {
  Board,
  Comment,
  Label,
  ProjectActivity,
  ProjectDetail,
  ProjectSummary,
  Task,
  TaskActivity,
  TaskDetail,
  WorkflowStatus,
} from '@saas/contracts';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import { CoreDb } from '../../src/platform/database/core-db.js';
import {
  addMember,
  admin,
  count,
  createOrgWithRoles,
  everyPage,
  ifMatch,
  joinProject,
  setLimit,
  startApi,
  type Browser,
  type Org,
} from './support.js';

let app: NestFastifyApplication;
let org: Org;
let base: string;
let owner: Awaited<ReturnType<typeof addMember>>;
let project: ProjectDetail;
let statuses: WorkflowStatus[];

const createProject = async (input: object = {}): Promise<ProjectDetail> => {
  const answer = await owner.b.post(`${base}/projects`, { name: 'Web', ...input });
  expect(answer.status, JSON.stringify(answer.body)).toBe(201);
  return answer.body as ProjectDetail;
};

beforeAll(async () => {
  app = await startApi();
  org = await createOrgWithRoles();
  base = `/v1/orgs/${org.id}`;
  await Promise.all([setLimit(org.id, 'seats', null), setLimit(org.id, 'projects', null)]);
  owner = await addMember(app, org, 'owner', 'Olivia Owner');
});
beforeEach(async () => {
  project = await createProject();
  statuses = (await owner.b.get(`${base}/projects/${project.id}/statuses`)).body.data;
});

const send = (title: string, input: object = {}, b = owner.b, projectId = project.id) =>
  b.post(`${base}/projects/${projectId}/tasks`, { title, ...input });
const create = async (title: string, input: object = {}, projectId = project.id): Promise<TaskDetail> => {
  const answer = await send(title, input, owner.b, projectId);
  expect(answer.status, JSON.stringify(answer.body)).toBe(201);
  return answer.body as TaskDetail;
};
const read = async (id: string, b = owner.b) => (await b.get(`${base}/tasks/${id}`)).body as TaskDetail;
const edit = (id: string, body: object, version: number, b = owner.b) =>
  b.send('PATCH', `${base}/tasks/${id}`, body, ifMatch(version));
const move = (id: string, status: number, beforeTaskId: string | null = null, b = owner.b) =>
  b.post(`${base}/tasks/${id}/move`, { statusId: statuses[status]?.id, beforeTaskId });
const board = async () => (await owner.b.get(`${base}/projects/${project.id}/board`)).body as Board;
const column = async (index: number) =>
  (await board()).columns[index]?.tasks.map((task) => task.title).join(' ') ?? '';
const titles = async (query: string, b = owner.b) =>
  (await everyPage<Task>(b, `${base}/tasks${query}`)).map((task) => task.title);
const history = async (id: string) =>
  (await everyPage<TaskActivity>(owner.b, `${base}/tasks/${id}/activity`)).reverse();

describe('creating tasks', () => {
  test('returns everything that was sent, with a number people can quote', async () => {
    const label = (await owner.b.post(`${base}/labels`, { name: randomUUID(), color: '#AABBCC' }))
      .body as Label;
    expect(label.color).toBe('#aabbcc');
    const input = {
      description: 'Some *text*',
      priority: 'high',
      estimate: 1.15,
      startDate: '2027-01-31',
      dueDate: '2027-02-28',
    };
    const links = { assigneeUserId: owner.userId, labelIds: [label.id, label.id] };
    const task = await create('First', { ...input, ...links });
    expect(task).toMatchObject({
      ...input,
      key: `${project.key}-1`,
      title: 'First',
      status: { name: 'Backlog', category: 'backlog' },
      assignee: { userId: owner.userId, displayName: 'Olivia Owner' },
      createdBy: { userId: owner.userId },
      labelIds: [label.id],
      completedAt: null,
      watching: true,
      version: 1,
    });
    expect(await read(task.id)).toEqual(task);
  });

  test('gives each its own number and position, also for simultaneous requests', async () => {
    const made = await Promise.all(Array.from({ length: 20 }, (_, n) => create(`T${n}`)));
    expect(made.map((task) => Number(task.key.split('-')[1])).sort((x, y) => x - y)).toEqual(
      Array.from({ length: 20 }, (_, n) => n + 1),
    );
    const ranks = await admin.query<{ rank: string }>('SELECT rank FROM core.tasks WHERE project_id = $1', [
      project.id,
    ]);
    expect(new Set(ranks.rows.map((row) => row.rank)).size).toBe(20);
  });

  test('a retry with the same key makes no second task', async () => {
    const again = () =>
      owner.b.send(
        'POST',
        `${base}/projects/${project.id}/tasks`,
        { title: 'Once' },
        { 'idempotency-key': `once-${project.id}` },
      );
    const [first, second] = [await again(), await again()];
    expect(second.body).toEqual(first.body);
    expect(await count('core.tasks WHERE project_id = $1', [project.id])).toBe(1);
  });

  test('refuses links to anything outside the project', async () => {
    const other = await createProject();
    const theirs = (await owner.b.get(`${base}/projects/${other.id}/statuses`)).body.data[0].id as string;
    const parent = await create('Parent', {}, other.id);
    const { userId } = await addMember(app, org, 'member');
    const hidden = await createProject({ visibility: 'private' });
    const refused = async (input: object, projectId = project.id) =>
      (await send('T', input, owner.b, projectId)).body.code as string;
    expect(await refused({ statusId: theirs })).toBe('invalid_reference');
    expect(await refused({ parentId: parent.id })).toBe('invalid_reference');
    expect(await refused({ labelIds: [randomUUID()] })).toBe('invalid_reference');
    expect(await refused({ milestoneId: randomUUID() })).toBe('invalid_reference');
    // Someone who cannot open the project cannot be given work in it.
    expect(await refused({ assigneeUserId: userId }, hidden.id)).toBe('invalid_reference');
    expect(await refused({ assigneeUserId: randomUUID() })).toBe('invalid_reference');
    expect(await refused({ startDate: '2027-02-02', dueDate: '2027-02-01' })).toBe('rule_violated');
    expect((await send(' ')).status).toBe(400);
    expect((await send('T', { status: 'Done' })).status).toBe(400);
    // Nothing of that was kept, not even a number.
    expect((await create('Next')).key).toBe(`${project.key}-1`);
  });

  test('subtasks go one level deep, are counted, and are deleted with their parent', async () => {
    const parent = await create('Parent');
    const [open, done] = [
      await create('Open', { parentId: parent.id }),
      await create('Done', { parentId: parent.id, statusId: statuses[3]?.id }),
    ];
    expect((await read(parent.id)).subtasks).toEqual({ total: 2, closed: 1 });
    expect((await send('Deeper', { parentId: open.id })).body).toMatchObject({
      code: 'rule_violated',
      detail: 'A subtask cannot have subtasks',
    });
    expect(await titles(`?parentId=${parent.id}`)).toEqual(['Done', 'Open']);
    expect(await titles(`?projectId=${project.id}&parentId=none`)).toEqual(['Parent']);
    expect((await owner.b.send('DELETE', `${base}/tasks/${parent.id}`)).status).toBe(200);
    for (const { id } of [parent, open, done]) {
      expect((await owner.b.get(`${base}/tasks/${id}`)).status).toBe(404);
    }
    expect((await send('Late', { parentId: parent.id })).body.code).toBe('invalid_reference');
    expect(await count(`core.outbox_events WHERE type = 'task.deleted' AND org_id = $1`, [org.id])).toBe(3);
  });

  test('nothing around a deleted task can be read or added any more', async () => {
    const { id } = await create('Gone');
    const [task, { b }] = [`${base}/tasks/${id}`, owner];
    const file = { fileName: 'a.txt', sizeBytes: 1, contentType: 'text/plain' };
    const around = () =>
      Promise.all([
        ...['', '/comments', '/attachments', '/activity'].map((path) => b.get(task + path)),
        b.post(`${task}/comments`, { body: 'Hello' }),
        b.post(`${task}/attachments`, file),
        b.send('PUT', `${task}/watch`),
        edit(id, { title: 'Back' }, 1),
      ]).then((answers) => answers.map((answer) => answer.status));
    expect(await around()).toEqual([200, 200, 200, 200, 201, 201, 200, 200]);
    await b.send('DELETE', task);
    expect(await around()).toEqual(Array(8).fill(404));
  });
});

describe('editing tasks', () => {
  test('two people editing: the second is told, not overwritten', async () => {
    const { id } = await create('Old');
    const answers = await Promise.all([edit(id, { title: 'A' }, 1), edit(id, { title: 'B' }, 1)]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 412]);
    expect((await owner.b.send('PATCH', `${base}/tasks/${id}`, { title: 'C' })).status).toBe(428);
    expect((await read(id)).version).toBe(2);
  });

  test('changes only what was sent, clears with null, and records before and after', async () => {
    const { id } = await create('Old', { dueDate: '2027-05-01', estimate: 2, priority: 'low' });
    const changed = await edit(id, { title: 'New', dueDate: null, description: 'Long' }, 1);
    expect(changed.body).toMatchObject({
      title: 'New',
      dueDate: null,
      estimate: 2,
      priority: 'low',
      version: 2,
    });
    // Nothing new in it, so there is nothing to record.
    expect((await edit(id, { title: 'New', estimate: 2 }, 2)).body.version).toBe(2);
    const entries = await history(id);
    expect(entries.map((entry) => entry.action)).toEqual(['task.created', 'task.updated']);
    expect(entries[1]).toMatchObject({
      actor: { userId: owner.userId, displayName: 'Olivia Owner' },
      changes: { title: ['Old', 'New'], dueDate: ['2027-05-01', null], description: true },
    });
    const { rows } = await admin.query<{ payload: unknown }>(
      `SELECT payload FROM core.outbox_events WHERE type = 'task.updated' AND aggregate_id = $1`,
      [id],
    );
    expect(rows).toEqual([
      {
        payload: {
          projectId: project.id,
          changed: ['title', 'description', 'dueDate'],
          actorUserId: owner.userId,
        },
      },
    ]);
  });

  test('assigning is a right of its own', async () => {
    const role = async (permissions: string[]) => {
      const { id } = (
        await owner.b.post(`${base}/roles`, { scope: 'project', name: randomUUID(), permissions })
      ).body as { id: string };
      const person = await addMember(app, org, 'member');
      const url = `${base}/projects/${project.id}/members/${person.userId}`;
      expect((await owner.b.send('PUT', url, { roleId: id })).status).toBe(200);
      return person;
    };
    const writer = await role(['project.read', 'task.create', 'task.update']);
    const planner = await role(['project.read', 'task.assign']);
    const { id } = await create('T');
    const assign = { assigneeUserId: writer.userId };
    expect((await edit(id, assign, 1, writer.b)).status).toBe(403);
    expect((await edit(id, { title: 'X', ...assign }, 1, writer.b)).status).toBe(403);
    expect((await send('T', assign, writer.b)).status).toBe(403);
    expect((await edit(id, { title: 'X' }, 1, planner.b)).status).toBe(403);
    expect((await edit(id, assign, 1, planner.b)).body.assignee.userId).toBe(writer.userId);
    expect((await read(id, writer.b)).watching).toBe(true);
  });
});

describe('the board', () => {
  test('cards go where they are put, and new ones to the end', async () => {
    const [a, b, c] = [await create('a'), await create('b'), await create('c')];
    expect(await column(0)).toBe('a b c');
    await move(c.id, 0, a.id);
    expect(await column(0)).toBe('c a b');
    await move(c.id, 0, b.id);
    expect(await column(0)).toBe('a c b');
    await move(a.id, 0);
    expect(await column(0)).toBe('c b a');
    await move(b.id, 1);
    await move(a.id, 1, b.id);
    expect([await column(0), await column(1)]).toEqual(['c', 'a b']);
    const { columns } = await board();
    expect(columns.map((entry) => entry.total)).toEqual([1, 2, 0, 0]);
  });

  test('a repeated move changes nothing more', async () => {
    const [a, b] = [await create('a'), await create('b')];
    const first = await move(b.id, 0, a.id);
    const second = await move(b.id, 0, a.id);
    expect(second.body.version).toBe(first.body.version);
    expect((await move(b.id, 0, b.id)).body.version).toBe(first.body.version);
    expect((await move(b.id, 1)).body.version).toBe((await move(b.id, 1)).body.version);
    // The neighbor went elsewhere since the board was drawn.
    expect((await move(a.id, 0, b.id)).body.code).toBe('invalid_reference');
  });

  test('finishing and reopening set the time of completion', async () => {
    const { id } = await create('a');
    const done = (await move(id, 3)).body as TaskDetail;
    expect(done.completedAt).not.toBeNull();
    expect((await move(id, 1)).body.completedAt).toBeNull();
    expect((await history(id)).map((entry) => entry.changes)).toEqual([
      {},
      { status: ['Backlog', 'Done'] },
      { status: ['Done', 'To do'] },
    ]);
  });

  test('many people moving cards at once leave every card in one place', async () => {
    const tasks = await Promise.all(Array.from({ length: 12 }, (_, n) => create(`T${n}`)));
    const positions = async () => {
      const { rows } = await admin.query<{ n: string }>(
        `SELECT count(DISTINCT (status_id, rank)) AS n FROM core.tasks WHERE project_id = $1`,
        [project.id],
      );
      return Number(rows[0]?.n);
    };
    // All to the end of the same column: without taking turns, several would compute the same position.
    await Promise.all(tasks.map((task) => move(task.id, 1)));
    expect(await positions()).toBe(12);
    const answers = await Promise.all(
      Array.from({ length: 60 }, (_, n) => {
        const [task, neighbor] = [tasks[n % 12], tasks[(n * 5 + 1) % 12]];
        return move(task?.id ?? '', n % 3, n % 2 ? (neighbor?.id ?? null) : null);
      }),
    );
    // 422: the neighbor had just left that column.
    expect(answers.every((answer) => [200, 422].includes(answer.status))).toBe(true);
    expect(await positions()).toBe(12);
  });

  test('a long column continues in the same order', async () => {
    for (const title of ['a', 'b', 'c', 'd', 'e']) await create(title);
    const { columns } = (await owner.b.get(`${base}/projects/${project.id}/board?limit=2`)).body as Board;
    expect(columns[0]).toMatchObject({ total: 5, tasks: [{ title: 'a' }, { title: 'b' }] });
    const rest = await owner.b.get(
      `${base}/tasks?sort=board&statusId=${statuses[0]?.id}&cursor=${columns[0]?.nextCursor}`,
    );
    expect((rest.body.data as Task[]).map((task) => task.title)).toEqual(['c', 'd', 'e']);
  });

  test('can be narrowed down, and then counts only what matches', async () => {
    await create('plain');
    await create('mine', { assigneeUserId: owner.userId });
    await create('mine too', { assigneeUserId: owner.userId, priority: 'high' });
    const shown = async (filter: string) => {
      const answer = await owner.b.get(`${base}/projects/${project.id}/board?${filter}`);
      expect(answer.status, filter).toBe(200);
      const [first] = (answer.body as Board).columns;
      return [first?.total, ...(first?.tasks.map((task) => task.title) ?? [])];
    };
    expect(await shown('')).toEqual([3, 'plain', 'mine', 'mine too']);
    expect(await shown('assignee=me')).toEqual([2, 'mine', 'mine too']);
    expect(await shown('assignee=me&limit=1')).toEqual([2, 'mine']);
    expect(await shown('assignee=none')).toEqual([1, 'plain']);
    expect(await shown('assignee=me&priority=high&milestoneId=none')).toEqual([1, 'mine too']);
    expect(await shown(`labelId=${randomUUID()}`)).toEqual([0]);
    expect((await owner.b.get(`${base}/projects/${project.id}/board?assignee=x`)).status).toBe(400);
  });
});

describe('statuses', () => {
  const url = () => `${base}/projects/${project.id}/statuses`;
  const input = (name: string, category = 'todo') => ({ name, category, wipLimit: 3 });

  test('can be added, changed, ordered, and not doubled', async () => {
    const added = await owner.b.post(url(), input('Review', 'in_progress'));
    expect(added.body).toMatchObject({ name: 'Review', category: 'in_progress', wipLimit: 3 });
    expect((await owner.b.post(url(), input('REVIEW'))).status).toBe(409);
    const order = [added.body.id as string, ...statuses.map((status) => status.id)];
    const orderUrl = `${base}/projects/${project.id}/status-order`;
    const ordered = await owner.b.send('PUT', orderUrl, { statusIds: order });
    expect((ordered.body.data as WorkflowStatus[]).map((status) => status.id)).toEqual(order);
    for (const wrong of [order.slice(1), [...order, order[0]], [...order.slice(1), randomUUID()]]) {
      expect((await owner.b.send('PUT', orderUrl, { statusIds: wrong })).status).toBe(422);
    }
    expect((await owner.b.send('PUT', `${url()}/${randomUUID()}`, input('X'))).status).toBe(404);
  });

  test('one in use cannot start to mean finished', async () => {
    const done = await create('Done', { statusId: statuses[3]?.id });
    const change = (index: number, category: string) =>
      owner.b.send('PUT', `${url()}/${statuses[index]?.id}`, input(`S${index}`, category));
    expect((await change(3, 'todo')).body.code).toBe('rule_violated');
    expect((await change(3, 'cancelled')).status).toBe(200);
    expect((await change(1, 'done')).status).toBe(200); // empty
    expect((await read(done.id)).status).toMatchObject({ name: 'S3', category: 'cancelled' });
  });

  test('deleting one moves its tasks below those already there, in order', async () => {
    for (const title of ['a', 'b', 'c']) await create(title);
    const stay = await create('x', { statusId: statuses[3]?.id });
    await owner.b.send('DELETE', `${base}/tasks/${(await create('gone')).id}`);
    const remove = (index: number, moveTo?: string) =>
      owner.b.send('DELETE', `${url()}/${statuses[index]?.id}${moveTo ? `?moveTo=${moveTo}` : ''}`);
    expect((await remove(0)).body.detail).toMatch(/moveTo/);
    expect((await remove(0, statuses[0]?.id)).body.code).toBe('invalid_reference');
    expect((await remove(0, statuses[3]?.id)).status).toBe(200);
    expect(await column(2)).toBe('x a b c');
    const [moved] = (await board()).columns[2]?.tasks.slice(1) ?? [];
    expect(moved?.completedAt).not.toBeNull();
    expect((await history(moved?.id ?? '')).at(-1)?.changes).toEqual({ status: ['Backlog', 'Done'] });
    // The column still works after the bulk move.
    await owner.b.post(`${base}/tasks/${stay.id}/move`, { statusId: statuses[3]?.id });
    const { id } = await create('new', { statusId: statuses[3]?.id });
    await owner.b.post(`${base}/tasks/${id}/move`, { statusId: statuses[3]?.id, beforeTaskId: moved?.id });
    expect(await column(2)).toBe('new a b c x');
    // Empty ones need no target, and one must stay.
    expect((await remove(1)).status).toBe(200);
    expect((await remove(2)).status).toBe(200);
    expect((await remove(3)).body.code).toBe('rule_violated');
  });
});

describe('dependencies', () => {
  const block = (task: string, by: string, b = owner.b) =>
    b.send('PUT', `${base}/tasks/${task}/blockers/${by}`);

  test('show on both sides until the blocker is finished', async () => {
    const [first, second] = [await create('First'), await create('Second')];
    const linked = (await block(second.id, first.id)).body as TaskDetail;
    expect(linked).toMatchObject({
      openBlockers: 1,
      blockedBy: [{ id: first.id, key: first.key, closed: false }],
    });
    expect((await block(second.id, first.id)).status).toBe(200);
    expect((await history(second.id)).map((entry) => entry.action)).toEqual([
      'task.created',
      'task.blocker_added',
    ]);
    expect((await read(first.id)).blocks).toMatchObject([{ id: second.id }]);
    await move(first.id, 3);
    expect(await read(second.id)).toMatchObject({ openBlockers: 0, blockedBy: [{ closed: true }] });
    expect((await owner.b.send('DELETE', `${base}/tasks/${second.id}/blockers/${first.id}`)).status).toBe(
      200,
    );
    expect((await read(second.id)).blockedBy).toEqual([]);
  });

  test('never form a circle, not even through simultaneous requests', async () => {
    const [a, b, c] = [await create('a'), await create('b'), await create('c')];
    expect((await block(a.id, a.id)).body.code).toBe('rule_violated');
    await block(b.id, a.id);
    const answers = await Promise.all([block(c.id, b.id), block(a.id, c.id)]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 422]);
  });

  test('to a hidden project cannot be made or seen', async () => {
    const hidden = await createProject({ visibility: 'private' });
    const secret = await create('Secret', {}, hidden.id);
    const task = await create('Visible');
    const { b, userId } = await addMember(app, org, 'member');
    await joinProject(org, project.id, userId, 'developer');
    expect((await block(task.id, secret.id, b)).status).toBe(404);
    expect((await block(task.id, secret.id)).body.openBlockers).toBe(1);
    expect(await read(task.id, b)).toMatchObject({ openBlockers: 0, blockedBy: [] });
    const seen = JSON.stringify((await b.get(`${base}/tasks/${task.id}/activity`)).body);
    expect(seen).not.toContain(secret.key);
    const listed = (await b.get(`${base}/tasks?projectId=${project.id}`)).body.data as Task[];
    expect(listed[0]?.openBlockers).toBe(0);
    expect((await b.send('DELETE', `${base}/tasks/${task.id}/blockers/${secret.id}`)).status).toBe(404);
  });
});

describe('finding tasks', () => {
  test('filters combine, and every sort order has complete pages', async () => {
    const { userId } = await addMember(app, org, 'member');
    await joinProject(org, project.id, userId, 'developer');
    const label = (await owner.b.post(`${base}/labels`, { name: randomUUID(), color: '#112233' }))
      .body as Label;
    const { id: milestoneId } = (
      await owner.b.post(`${base}/projects/${project.id}/milestones`, { name: 'Beta' })
    ).body as { id: string };
    await create('a', { priority: 'low', dueDate: '2027-03-01', assigneeUserId: userId });
    await create('b', { priority: 'urgent', labelIds: [label.id] });
    await create('c', {
      milestoneId,
      priority: 'low',
      dueDate: '2027-01-01',
      labelIds: [label.id],
      assigneeUserId: userId,
    });
    await create('d', { dueDate: '2027-02-01', statusId: statuses[3]?.id });
    await create('e', { dueDate: '2027-02-01', assigneeUserId: owner.userId });
    const found = async (query: string) => (await titles(`?projectId=${project.id}${query}`)).join('');
    expect(await found('')).toBe('edcba');
    expect(await found('&sort=dueDate')).toBe('cdea');
    expect(await found('&sort=-priority')).toBe('bcaed');
    expect(await found('&sort=-updatedAt')).toBe('edcba');
    expect(await found(`&sort=board&statusId=${statuses[0]?.id}`)).toBe('abce');
    expect(await found(`&assignee=${userId}`)).toBe('ca');
    expect(await found('&assignee=me')).toBe('e');
    expect(await found('&assignee=none')).toBe('db');
    expect(await found(`&labelId=${label.id}&priority=low`)).toBe('c');
    expect(await found('&closed=true')).toBe('d');
    expect(await found('&closed=false&dueTo=2027-02-01')).toBe('ec');
    expect(await found('&dueFrom=2027-02-01&dueTo=2027-02-28')).toBe('ed');
    expect(await found('&category=done')).toBe('d');
    expect(await found('&milestoneId=none&createdBy=me')).toBe('edba');
    expect(await found(`&milestoneId=${milestoneId}&createdBy=${owner.userId}`)).toBe('c');
    expect(await found(`&createdBy=${userId}`)).toBe('');
    for (const bad of ['?sort=board', '?dueTo=2027-02-30', '?assignee=nobody', '?cursor=x']) {
      expect((await owner.b.get(`${base}/tasks${bad}`)).status, bad).toBe(400);
    }
  });

  test('a cursor works only for the order it came from', async () => {
    for (const dueDate of ['2027-01-01', '2027-01-02']) await create(dueDate, { dueDate });
    const sorts = ['-createdAt', '-updatedAt', 'dueDate', '-priority'];
    const list = (sort: string) => owner.b.get(`${base}/tasks?projectId=${project.id}&limit=1&sort=${sort}`);
    const page = (sort: string, cursor: string) => list(`${sort}&cursor=${cursor}`);
    const cursors = await Promise.all(
      sorts.map(async (sort) => {
        const { nextCursor } = (await list(sort)).body;
        expect((await page(sort, nextCursor)).status, sort).toBe(200);
        return nextCursor as string;
      }),
    );
    for (const position of [
      '9'.repeat(30),
      '2027-02-30',
      '2027-02-30 10:00:00+00',
      '10:00:00 Nowhere/City',
    ]) {
      cursors.push(Buffer.from(JSON.stringify({ position, id: randomUUID() })).toString('base64url'));
    }
    const answers = await Promise.all(
      sorts.map((sort) => Promise.all(cursors.map(async (cursor) => (await page(sort, cursor)).status))),
    );
    expect(answers).toEqual(
      sorts.map((sort) => cursors.map((_, from) => (sorts[from] === sort ? 200 : 400))),
    );
  });

  test('search finds words, phrases and keys, the best match first', async () => {
    const word = `w${randomUUID().slice(0, 8)}`;
    await create('Something else', { description: `Mentions ${word} here` });
    const best = await create(`Fix the ${word} export`);
    await create(`Export without the word`);
    expect(await titles(`?q=${word}`)).toEqual([best.title, 'Something else']);
    expect(await titles(`?q=${encodeURIComponent(`"${word} exports"`)}`)).toEqual([best.title]);
    expect(await titles(`?q=${encodeURIComponent(`${word} -export`)}`)).toEqual(['Something else']);
    expect(await titles(`?q=${best.key.toLowerCase()}`)).toEqual([best.title]);
    expect(await titles(`?q=${word}&priority=high`)).toEqual([]);
    for (const odd of ["'", '"', '\\', '%', '&|!', ':*', 'a:b <-> c']) {
      expect((await owner.b.get(`${base}/tasks?q=${encodeURIComponent(odd)}`)).status, odd).toBe(200);
    }
  });

  test('never shows tasks of hidden projects, by any filter', async () => {
    const hidden = await createProject({ visibility: 'private' });
    const word = `w${randomUUID().slice(0, 8)}`;
    const { b, userId } = await addMember(app, org, 'member');
    const secret = await create(`Secret ${word}`, { labelIds: [] }, hidden.id);
    // Left over from when they could see it.
    await admin.query('UPDATE core.tasks SET assignee_user_id = $1 WHERE id = $2', [userId, secret.id]);
    for (const query of [`q=${word}`, `q=${secret.key}`, 'assignee=me', `parentId=${secret.id}`]) {
      expect(await titles(`?${query}`, b), query).toEqual([]);
    }
    for (const query of [`projectId=${hidden.id}`, `projectId=${hidden.id}&q=${word}`]) {
      expect((await b.get(`${base}/tasks?${query}`)).status, query).toBe(404);
    }
    expect((await titles('', b)).includes(secret.title)).toBe(false);
    await joinProject(org, hidden.id, userId, 'project_viewer');
    expect(await titles(`?q=${word}`, b)).toEqual([secret.title]);
  });
});

test('labels, links and columns have a limit', async () => {
  /** In portions, because a server refuses an organization that asks for too much at once. */
  const many = async <T>(total: number, make: (n: number) => Promise<T>) => {
    const made: T[] = [];
    while (made.length < total) {
      const portion = Array.from({ length: Math.min(total - made.length, 20) }, (_, n) => made.length + n);
      made.push(...(await Promise.all(portion.map(make))));
    }
    return made;
  };
  const labels = await many(21, async () => {
    const label = await owner.b.post(`${base}/labels`, { name: randomUUID(), color: '#112233' });
    return (label.body as Label).id;
  });
  const others = await many(51, (n) => create(`Other ${n}`));
  const { id } = await create('Popular', { labelIds: labels.slice(1) });
  const refused = async (answer: ReturnType<Browser['send']>) => (await answer).body.detail as unknown;
  const put = (path: string) => owner.b.send('PUT', `${base}/tasks/${id}/${path}`);
  expect(await refused(put(`labels/${labels[0]}`))).toBe('A task can have 20 labels');
  await many(50, (n) => put(`blockers/${others[n]?.id}`));
  expect(await refused(put(`blockers/${others[50]?.id}`))).toBe('A task can wait for 50 others');
  const popular = await read(id);
  expect([popular.labelIds.length, popular.blockedBy.length]).toEqual([20, 50]);

  const addColumn = (n: number) =>
    owner.b.post(`${base}/projects/${project.id}/statuses`, { name: `Column ${n}`, category: 'in_progress' });
  for (let n = statuses.length; n < 30; n++) expect((await addColumn(n)).status).toBe(201);
  expect(await refused(addColumn(31))).toBe('A project can have 30 statuses');
});

test('labels are shared, unique, and disappear from tasks when deleted', async () => {
  const name = randomUUID();
  const url = `${base}/labels`;
  const label = (await owner.b.post(url, { name, color: '#112233' })).body as Label;
  expect((await owner.b.post(url, { name: name.toUpperCase(), color: '#112233' })).status).toBe(409);
  expect((await owner.b.post(url, { name: 'x', color: 'red' })).status).toBe(400);
  const { id } = await create('T');
  const on = () => owner.b.send('PUT', `${base}/tasks/${id}/labels/${label.id}`);
  expect((await on()).body.labelIds).toEqual([label.id]);
  expect((await on()).status).toBe(200);
  expect((await history(id)).map((entry) => entry.action)).toEqual(['task.created', 'task.label_added']);
  expect((await owner.b.send('PUT', `${base}/tasks/${id}/labels/${randomUUID()}`)).status).toBe(404);
  const renamed = { name: `${name}!`, color: '#445566' };
  expect((await owner.b.send('PUT', `${url}/${label.id}`, renamed)).body).toEqual({
    id: label.id,
    ...renamed,
  });
  expect((await owner.b.send('DELETE', `${url}/${label.id}`)).status).toBe(200);
  expect((await read(id)).labelIds).toEqual([]);
});

describe('comments', () => {
  const url = (taskId: string) => `${base}/tasks/${taskId}/comments`;
  const write = (b: Browser, taskId: string, body: string, mentionedUserIds: string[] = []) =>
    b.post(url(taskId), { body, mentionedUserIds });

  test('are listed as a conversation, and make their writers and those they mention watch', async () => {
    const task = await create('T');
    const [writer, named] = [
      await addMember(app, org, 'member', 'Wanda'),
      await addMember(app, org, 'viewer', 'Noah'),
    ];
    await joinProject(org, project.id, writer.userId, 'developer');
    expect((await read(task.id, writer.b)).watching).toBe(false);
    const first = await write(writer.b, task.id, '<b>Hi</b> @Noah', [named.userId, named.userId]);
    expect(first.body).toMatchObject({
      author: { displayName: 'Wanda' },
      body: '<b>Hi</b> @Noah', // as written; whoever shows it makes it safe
      mentions: [{ userId: named.userId, displayName: 'Noah' }],
      editedAt: null,
    });
    for (const body of ['2', '3', '4']) await write(owner.b, task.id, body);
    const all = await everyPage<Comment>(owner.b, url(task.id));
    expect(all.map((comment) => comment.body)).toEqual(['<b>Hi</b> @Noah', '2', '3', '4']);
    expect((await read(task.id, writer.b)).watching).toBe(true);
    expect((await read(task.id, named.b)).watching).toBe(true);
    await named.b.send('DELETE', `${base}/tasks/${task.id}/watch`);
    expect((await read(task.id, named.b)).watching).toBe(false);
  });

  test('can be edited only by their author, and deleted also by a moderator', async () => {
    const task = await create('T');
    const [writer, other, lead] = await Promise.all(
      (['developer', 'developer', 'team_lead'] as const).map(async (role) => {
        const person = await addMember(app, org, 'member');
        await joinProject(org, project.id, person.userId, role);
        return person;
      }),
    );
    if (!writer || !other || !lead) throw new Error('not reached');
    const { id } = (await write(writer.b, task.id, 'Mine')).body as Comment;
    const change = (b: Browser, version: number) =>
      b.send('PATCH', `${url(task.id)}/${id}`, { body: 'Changed' }, ifMatch(version));
    const remove = (b: Browser, commentId = id) => b.send('DELETE', `${url(task.id)}/${commentId}`);
    for (const { b } of [other, lead, owner]) expect((await change(b, 1)).status).toBe(403);
    expect((await change(writer.b, 1)).body).toMatchObject({ body: 'Changed', version: 2 });
    expect((await change(writer.b, 1)).status).toBe(412);
    expect((await remove(other.b)).status).toBe(403);
    expect((await remove(lead.b)).status).toBe(200);
    expect((await remove(lead.b)).status).toBe(404);
    const own = (await write(writer.b, task.id, 'Mine too')).body as Comment;
    expect((await remove(writer.b, own.id)).status).toBe(200);
    expect((await owner.b.get(url(task.id))).body.data).toEqual([]);
    // Not through another task.
    const elsewhere = await create('Other');
    const third = (await write(writer.b, task.id, 'Third')).body as Comment;
    expect((await writer.b.send('DELETE', `${url(elsewhere.id)}/${third.id}`)).status).toBe(404);
  });

  test('cannot mention someone who may not open the project, and an edit announces only new names', async () => {
    const hidden = await createProject({ visibility: 'private' });
    const task = await create('T', {}, hidden.id);
    const [x, y] = [await addMember(app, org, 'member'), await addMember(app, org, 'member')];
    expect((await write(owner.b, task.id, 'Hi', [x.userId])).body.code).toBe('invalid_reference');
    for (const { userId } of [x, y]) await joinProject(org, hidden.id, userId, 'project_viewer');
    const { id } = (await write(owner.b, task.id, 'Hi', [x.userId])).body as Comment;
    const edited = await owner.b.send(
      'PATCH',
      `${url(task.id)}/${id}`,
      { body: 'Hi both', mentionedUserIds: [x.userId, y.userId] },
      ifMatch(1),
    );
    expect(edited.body.mentions).toHaveLength(2);
    const { rows } = await admin.query<{ named: string[] }>(
      `SELECT payload -> 'mentionedUserIds' AS named FROM core.outbox_events WHERE aggregate_id = $1 ORDER BY id`,
      [id],
    );
    expect(rows.map((row) => row.named)).toEqual([[x.userId], [y.userId]]);
  });
});

test('summaries and searches wait in the line for heavy work, and lists do not', async () => {
  const tenant = vi.spyOn(app.get(CoreDb, { strict: false }), 'tenant');
  const heavy = async (path: string) => {
    tenant.mockClear();
    expect((await owner.b.get(`${base}/${path}`)).status).toBe(200);
    return tenant.mock.calls.some(([, , options]) => options?.heavy);
  };
  expect(await heavy(`projects/${project.id}/summary`)).toBe(true);
  expect(await heavy('tasks?q=door')).toBe(true);
  expect(await heavy('tasks')).toBe(false);
  expect(await heavy(`projects/${project.id}/board`)).toBe(false);
  tenant.mockRestore();
});

describe('the overview of a project', () => {
  /** A day where it is already tomorrow for half of the world, counted from today there. */
  const zone = 'Pacific/Kiritimati';
  const day = (offset: number) =>
    new Intl.DateTimeFormat('sv-SE', { timeZone: zone }).format(new Date(Date.now() + offset * 86_400_000));
  const summary = async (b = owner.b) => await b.get(`${base}/projects/${project.id}/summary`);
  const at = (category: string) => statuses.findIndex((status) => status.category === category);

  test('counts work by status, priority, person and week, with the days of the organization', async () => {
    await admin.query(`UPDATE core.organizations SET settings = settings || $2 WHERE id = $1`, [
      org.id,
      JSON.stringify({ timezone: zone }),
    ]);
    const mine = { assigneeUserId: owner.userId };
    await create('Late', { dueDate: day(-1), priority: 'high', ...mine });
    await create('Today', { dueDate: day(0), priority: 'high', ...mine });
    await create('In a week', { dueDate: day(7), priority: 'urgent' });
    await create('Later', { dueDate: day(8) });
    const [done, dropped, old, deleted] = await Promise.all(
      ['A', 'B', 'C', 'D'].map((name) => create(name, mine)),
    );
    for (const [task, category] of [
      [done, 'done'],
      [dropped, 'cancelled'],
      [old, 'done'],
    ] as const) {
      // A new project has no column for cancelled work.
      if (at(category) < 0) {
        const added = await owner.b.post(`${base}/projects/${project.id}/statuses`, { name: 'No', category });
        expect(added.status, JSON.stringify(added.body)).toBe(201);
        statuses.push(added.body as WorkflowStatus);
      }
      expect((await move(task?.id ?? '', at(category))).status).toBe(200);
    }
    await owner.b.send('DELETE', `${base}/tasks/${deleted?.id ?? ''}`);
    await admin.query(
      `UPDATE core.tasks SET created_at = now() - interval '100 days', completed_at = now() - interval '7 days'
       WHERE id = $1`,
      [old?.id],
    );

    const { status, body } = await summary();
    expect(status, JSON.stringify(body)).toBe(200);
    const { tasks, statuses: columns, priorities, people, weeks } = body as ProjectSummary;
    expect(tasks).toEqual({ open: 4, closed: 3, overdue: 1, dueSoon: 2, unassigned: 2 });
    expect(columns.filter(({ total }) => total > 0).map((one) => [one.status.category, one.total])).toEqual([
      ['backlog', 4],
      ['done', 2],
      ['cancelled', 1],
    ]);
    expect(priorities.map(({ priority, open }) => [priority, open])).toEqual([
      ['urgent', 1],
      ['high', 2],
      ['medium', 0],
      ['low', 0],
      ['none', 1],
    ]);
    expect(people).toEqual([
      { person: { userId: owner.userId, displayName: 'Olivia Owner' }, open: 2, overdue: 1 },
    ]);
    // What was cancelled is not finished, and the task from long ago was created before these weeks.
    expect(weeks).toHaveLength(8);
    expect(weeks.at(-1)).toEqual({ from: day(-6), to: day(0), created: 6, finished: 1 });
    expect(weeks.at(-2)).toEqual({ from: day(-13), to: day(-7), created: 0, finished: 1 });
    expect(weeks.slice(0, 6).every(({ created, finished }) => created + finished === 0)).toBe(true);
  });

  test('lists what happened, with the task, but nothing about deleted ones', async () => {
    const task = await create('Paint the door');
    const gone = await create('Gone');
    await move(task.id, 2);
    await owner.b.send('DELETE', `${base}/tasks/${gone.id}`);
    const entries = await everyPage<ProjectActivity>(owner.b, `${base}/projects/${project.id}/activity`);
    expect(entries.map((entry) => [entry.action, entry.task])).toEqual([
      ['task.updated', { id: task.id, key: task.key, title: 'Paint the door' }],
      ['task.created', { id: task.id, key: task.key, title: 'Paint the door' }],
    ]);
    expect(entries[0]).toMatchObject({ actor: { displayName: 'Olivia Owner' } });
  });

  test('is only for those who can open the project', async () => {
    const { b } = await addMember(app, org, 'member');
    expect((await summary(b)).status).toBe(200);
    await admin.query(`UPDATE core.projects SET visibility = 'private' WHERE id = $1`, [project.id]);
    expect((await summary(b)).status).toBe(404);
    expect((await b.get(`${base}/projects/${project.id}/activity`)).status).toBe(404);
  });
});
