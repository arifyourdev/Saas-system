import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import {
  notificationDefaults,
  type Comment,
  type Notification,
  type NotificationType,
  type Preference,
  type ProjectDetail,
  type TaskDetail,
  type WorkflowStatus,
} from '@saas/contracts';
import { beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import { NotificationEmail, Notify } from '../../src/modules/notifications/index.js';
import type { Mailer } from '../../src/platform/email/mailer.js';
import type { DomainEvent } from '../../src/platform/events/event.js';
import {
  addMember,
  admin,
  count,
  createOrgWithRoles,
  everyPage,
  ifMatch,
  joinProject,
  mails,
  mailTo,
  openCoreDb,
  setLimit,
  startApi,
  startWorker,
  webUrl,
  type Browser,
  type Org,
} from './support.js';

type Person = Awaited<ReturnType<typeof addMember>>;

let app: NestFastifyApplication;
let org: Org;
let base: string;
let owner: Person;
let ann: Person;
let project: ProjectDetail;
const db = openCoreDb();

beforeAll(async () => {
  [app] = await Promise.all([startApi(), startWorker()]);
});
beforeEach(async () => {
  org = await createOrgWithRoles();
  base = `/v1/orgs/${org.id}`;
  await Promise.all([setLimit(org.id, 'seats', null), setLimit(org.id, 'projects', null)]);
  [owner, ann] = await Promise.all([
    addMember(app, org, 'owner', 'Olivia Owner'),
    addMember(app, org, 'member', 'Ann'),
  ]);
  project = await createProject();
});

const create = async (url: string, input: object): Promise<unknown> => {
  const { status, body } = await owner.b.post(`${base}/${url}`, input);
  expect(status, JSON.stringify(body)).toBe(201);
  return body;
};
const createProject = async (input: object = {}) =>
  (await create('projects', { name: 'Web', ...input })) as ProjectDetail;
const createTask = async (input: object = {}, projectId = project.id) =>
  (await create(`projects/${projectId}/tasks`, { title: 'Login page', ...input })) as TaskDetail;
const comment = async (taskId: string, body: string, mentioned: Person[] = []) => {
  const mentionedUserIds = mentioned.map((person) => person.userId);
  return (await create(`tasks/${taskId}/comments`, { body, mentionedUserIds })) as Comment;
};
const watch = async (taskId: string, { b }: Person): Promise<void> => {
  expect((await b.send('PUT', `${base}/tasks/${taskId}/watch`)).status).toBe(200);
};
const prefer = async ({ b }: Person, type: NotificationType, inApp: boolean, email: boolean) => {
  const answer = await b.send('PUT', `${base}/notification-preferences/${type}`, { inApp, email });
  expect(answer.status).toBe(200);
};

/** Waits until every event so far has been looked at, so that "nothing came" means something. */
const settled = () =>
  vi.waitFor(
    async () => {
      const waiting = `core.outbox_events e WHERE e.org_id = $1 AND e.type = ANY ($2) AND NOT EXISTS (
        SELECT FROM core.processed_events p WHERE p.consumer = 'notify' AND p.event_id = e.id)`;
      expect(await count(waiting, [org.id, new Notify().eventTypes])).toBe(0);
    },
    { timeout: 10_000, interval: 20 },
  );
const read = async ({ b }: Person, query = ''): Promise<Notification[]> =>
  (await b.get(`${base}/notifications${query}`)).body.data as Notification[];
const inbox = async (person: Person): Promise<Notification[]> => {
  await settled();
  return await read(person);
};
const types = async (person: Person) => (await inbox(person)).map((one) => one.type);
const unread = async ({ b }: Person) =>
  (await b.get(`${base}/notifications/unread-count`)).body.count as number;

describe('people are told about', () => {
  test('a task they are given, at once or later, but not by themselves', async () => {
    const first = await createTask({ assigneeUserId: ann.userId });
    await settled(); // events that come close together have no fixed order
    const second = await createTask();
    const change = { assigneeUserId: ann.userId };
    await owner.b.send('PATCH', `${base}/tasks/${second.id}`, change, ifMatch(second.version));
    await createTask({ assigneeUserId: owner.userId });
    expect(await inbox(owner)).toEqual([]);
    const news = await inbox(ann);
    expect(news.map((one) => one.task?.id)).toEqual([second.id, first.id]);
    expect(news[1]).toEqual({
      id: expect.any(String),
      type: 'task.assigned',
      at: expect.any(String),
      readAt: null,
      actor: { userId: owner.userId, displayName: 'Olivia Owner' },
      project: { id: project.id, key: project.key, name: 'Web' },
      task: { id: first.id, key: first.key, title: 'Login page' },
      ...{ commentId: null, conversationId: null, fileId: null, status: null, dueDate: null },
      ...{ plan: null, endsAt: null, metric: null },
    });
  });

  test('tasks due tomorrow, once, in the morning where their organization is', async () => {
    const day = (offset: number) => new Date(Date.UTC(2031, 2, 10 + offset)).toISOString().slice(0, 10);
    await admin.query(`UPDATE core.organizations SET settings = '{"timezone":"Asia/Tokyo"}' WHERE id = $1`, [
      org.id,
    ]);
    const mine = { assigneeUserId: ann.userId, dueDate: day(1) };
    const due = await createTask({ ...mine, title: 'Tomorrow' });
    const moved = await createTask({ ...mine, title: 'Moved while the event waited' });
    await createTask({ ...mine, title: 'Later', dueDate: day(2) });
    await createTask({ title: 'Of nobody', dueDate: day(1) });
    await settled();
    const before = (await inbox(ann)).length;
    const remind = async (at: string) => {
      const { rows } = await admin.query<{ n: number }>('SELECT app.request_due_reminders($1) AS n', [at]);
      return rows[0]?.n;
    };
    expect(await remind('2031-03-09T22:59:00Z')).toBe(0); // 07:59 in Tokyo
    await admin.query(`UPDATE core.tasks SET due_date = '2031-03-20' WHERE id = $1`, [moved.id]);
    expect(await remind('2031-03-09T23:05:00Z')).toBe(1);
    expect(await remind('2031-03-10T00:05:00Z')).toBe(0);
    const news = (await inbox(ann)).slice(0, -before);
    expect(news).toMatchObject([
      {
        type: 'task.due_soon',
        task: { id: due.id },
        dueDate: day(1),
        actor: null,
        project: { id: project.id },
      },
    ]);
    expect((await mailTo(ann.email, /is due on|New notifications/)).Text).toContain(
      'is due on 11 March 2031',
    );
  });

  test('comments: those who are named, and then everyone else who watches', async () => {
    const [ben, eve] = [await addMember(app, org, 'member'), await addMember(app, org, 'member')];
    const task = await createTask();
    await Promise.all([watch(task.id, ann), watch(task.id, ben)]);
    const { id, version } = await comment(task.id, 'What do you think?', [ann]);
    expect((await inbox(ann)).map((one) => [one.type, one.commentId])).toEqual([['comment.mentioned', id]]);
    expect((await inbox(ben)).map((one) => [one.type, one.commentId])).toEqual([['comment.created', id]]);
    expect(await inbox(owner)).toEqual([]);

    // An edit is news only for someone it names for the first time.
    const edit = { body: 'And you?', mentionedUserIds: [ann.userId, eve.userId] };
    const edited = await owner.b.send(
      'PATCH',
      `${base}/tasks/${task.id}/comments/${id}`,
      edit,
      ifMatch(version),
    );
    expect(edited.status, JSON.stringify(edited.body)).toBe(200);
    expect(await types(eve)).toEqual(['comment.mentioned']);
    expect(await types(ann)).toEqual(['comment.mentioned']);
    expect(await types(ben)).toEqual(['comment.created']);
  });

  test('a new status of a task they watch, by the name it had then', async () => {
    const task = await createTask();
    await watch(task.id, ann);
    const { body } = await owner.b.get(`${base}/projects/${project.id}/statuses`);
    const done = (body.data as WorkflowStatus[]).find((status) => status.category === 'done');
    const answer = await owner.b.post(`${base}/tasks/${task.id}/move`, { statusId: done?.id });
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    const [news] = await inbox(ann);
    await admin.query(`UPDATE core.workflow_statuses SET name = 'Renamed' WHERE id = $1`, [done?.id]);
    expect(news).toMatchObject({ type: 'task.status_changed', status: done?.name });
    expect((await read(ann))[0]?.status).toBe(done?.name);
    // Any other change of a task is not worth an interruption.
    const { version } = answer.body as TaskDetail;
    await owner.b.send('PATCH', `${base}/tasks/${task.id}`, { title: 'Another' }, ifMatch(version));
    expect(await types(ann)).toEqual(['task.status_changed']);
  });

  test('a project they are added to, but not a changed role in it', async () => {
    const hidden = await createProject({ visibility: 'private' });
    const url = `${base}/projects/${hidden.id}/members/${ann.userId}`;
    expect((await owner.b.send('PUT', url, { roleId: org.roles.developer })).status).toBe(200);
    await settled();
    expect((await owner.b.send('PUT', url, { roleId: org.roles.project_viewer })).status).toBe(200);
    const news = await inbox(ann);
    expect(news.map((one) => [one.type, one.task, one.project?.id])).toEqual([
      ['project.added', null, hidden.id],
    ]);
  });

  test('a file of theirs that was refused', async () => {
    const task = await createTask();
    const fileId = randomUUID();
    const payload = { projectId: project.id, taskId: task.id, actorUserId: ann.userId };
    await admin.query(
      `INSERT INTO core.outbox_events (org_id, type, aggregate_id, payload) VALUES ($1, 'file.rejected', $2, $3)`,
      [org.id, fileId, payload],
    );
    expect(await inbox(ann)).toMatchObject([{ type: 'file.rejected', actor: null, fileId }]);
  });
});

describe('nobody is told about', () => {
  test('a task that was due, but is finished, given away or moved by the time the event arrives', async () => {
    const task = await createTask({ assigneeUserId: ann.userId, dueDate: '2031-03-11' });
    await settled();
    const consumer = new Notify();
    const arrives = async (change: string) => {
      await admin.query(`UPDATE core.tasks SET ${change} WHERE id = $1`, [task.id]);
      const event = {
        ...{ id: randomUUID(), type: 'task.due_soon', orgId: org.id, aggregateId: task.id },
        ...{ aggregateVersion: null, payload: { dueDate: '2031-03-11' }, traceContext: null },
        occurredAt: new Date().toISOString(),
      };
      await db.tenant({ orgId: org.id, userId: null }, (tx) => consumer.handle(tx, event));
      return (await types(ann)).filter((type) => type === 'task.due_soon').length;
    };
    expect(await arrives('due_date = due_date')).toBe(1);
    expect(await arrives(`due_date = '2031-03-12'`)).toBe(1);
    expect(await arrives(`due_date = '2031-03-11', completed_at = now()`)).toBe(1);
    expect(await arrives('completed_at = null, assignee_user_id = null')).toBe(1);
  });

  test('what they cannot open', async () => {
    const hidden = await createProject({ visibility: 'private' });
    const task = await createTask({}, hidden.id);
    const [gone, outside] = [await addMember(app, org, 'member'), await addMember(app, org, 'member')];
    // As if they had lost access between the comment and the notification.
    await admin.query(
      'INSERT INTO core.task_watchers (org_id, task_id, user_id) SELECT $1, $2, unnest($3::uuid[])',
      [org.id, task.id, [ann.userId, gone.userId, outside.userId]],
    );
    await joinProject(org, hidden.id, ann.userId, 'developer');
    await joinProject(org, hidden.id, gone.userId, 'developer');
    await admin.query(
      `UPDATE core.organization_members SET status = 'suspended' WHERE org_id = $1 AND user_id = $2`,
      [org.id, gone.userId],
    );
    await comment(task.id, 'Hello');
    expect(await types(ann)).toEqual(['comment.created']);
    expect(
      await count('core.notifications WHERE recipient_user_id = ANY ($1)', [[gone.userId, outside.userId]]),
    ).toBe(0);
  });

  test('the same event twice', async () => {
    const task = await createTask({ assigneeUserId: ann.userId });
    await settled();
    const { rows } = await admin.query<{ id: string; payload: DomainEvent['payload'] }>(
      `SELECT id, payload FROM core.outbox_events WHERE aggregate_id = $1 AND type = 'task.created'`,
      [task.id],
    );
    const event: DomainEvent = {
      ...{ id: rows[0]?.id ?? '', type: 'task.created', orgId: org.id, aggregateId: task.id },
      ...{ aggregateVersion: 1, payload: rows[0]?.payload ?? {}, traceContext: null },
      occurredAt: new Date().toISOString(),
    };
    // Even without the record of processed events, which is kept for a limited time.
    await db.tenant({ orgId: org.id, userId: null }, (tx) => new Notify().handle(tx, event));
    expect(await types(ann)).toEqual(['task.assigned']);
    expect(
      await count(`core.outbox_events WHERE org_id = $1 AND type = 'notification.created'`, [org.id]),
    ).toBe(1);
  });

  test('what they chose not to hear about', async () => {
    await prefer(ann, 'task.assigned', false, false);
    await createTask({ assigneeUserId: ann.userId });
    await settled();
    expect(await count('core.notifications WHERE recipient_user_id = $1', [ann.userId])).toBe(0);
  });
});

describe('the list', () => {
  /** Straight in the database, so a test can have many. */
  const insert = async (n: number, person = ann, taskId: string | null = null) =>
    (
      await admin.query<{ id: string }>(
        `INSERT INTO core.notifications (org_id, recipient_user_id, type, dedupe_key, data, project_id, task_id)
         SELECT $1, $2, 'project.added', gen_random_uuid(), '{}', $3, $4 FROM generate_series(1, $5) RETURNING id`,
        [org.id, person.userId, project.id, taskId, n],
      )
    ).rows.map((row) => row.id);

  test('comes in pages, the newest first, all or only the unread ones', async () => {
    const ids = (await insert(5)).sort().reverse();
    expect((await everyPage<Notification>(ann.b, `${base}/notifications`)).map((one) => one.id)).toEqual(ids);
    const [first, second] = ids;
    for (const id of [first, second, second]) {
      expect((await ann.b.send('PUT', `${base}/notifications/${id}/read`)).status).toBe(200);
    }
    expect((await read(ann, '?unread=true')).map((one) => one.id)).toEqual(ids.slice(2));
    expect((await read(ann))[0]?.readAt).not.toBeNull();
    expect(await unread(ann)).toBe(3);
    expect((await ann.b.send('DELETE', `${base}/notifications/${first}/read`)).status).toBe(200);
    expect(await unread(ann)).toBe(4);
    // Doing it again changes nothing, so nobody is told.
    expect(await count(`core.outbox_events WHERE org_id = $1 AND type = 'notification.read'`, [org.id])).toBe(
      3,
    );
    expect((await ann.b.get(`${base}/notifications?unread=maybe`)).status).toBe(400);
    expect((await ann.b.get(`${base}/notifications?limit=101`)).status).toBe(400);
  });

  test('can be marked as read up to what was on the screen', async () => {
    const ids = (await insert(4)).sort();
    const readAll = (upTo?: string) => ann.b.post(`${base}/notifications/read-all`, { upTo });
    expect((await readAll(ids[2])).status).toBe(200);
    expect((await read(ann, '?unread=true')).map((one) => one.id)).toEqual([ids[3]]);
    expect((await readAll()).status).toBe(400);
  });

  test('stops counting at 100', async () => {
    await insert(103);
    expect(await unread(ann)).toBe(100);
  });

  test('belongs to one person in one organization', async () => {
    const [id = ''] = await insert(1);
    const ben = await addMember(app, org, 'owner');
    expect([await read(ben), await unread(ben)]).toEqual([[], 0]);
    for (const method of ['PUT', 'DELETE'] as const) {
      expect((await ben.b.send(method, `${base}/notifications/${id}/read`)).status).toBe(404);
    }
    await ben.b.post(`${base}/notifications/read-all`, { upTo: id });
    expect(await unread(ann)).toBe(1);

    const other = await createOrgWithRoles();
    await admin.query(
      'INSERT INTO core.organization_members (org_id, user_id, role_id) VALUES ($1, $2, $3)',
      [...[other.id, ann.userId, other.roles.member]],
    );
    const there = `/v1/orgs/${other.id}/notifications`;
    expect((await ann.b.get(there)).body.data).toEqual([]);
    expect((await ann.b.send('PUT', `${there}/${id}/read`)).status).toBe(404);
  });

  test('follows the present: new titles show, and what was deleted or closed to them does not', async () => {
    const task = await createTask({ assigneeUserId: ann.userId });
    const [first] = await inbox(ann);
    expect(first?.task?.title).toBe('Login page');
    const renamed = await owner.b.send(
      ...(['PATCH', `${base}/tasks/${task.id}`, { title: 'Sign-in page' }, ifMatch(task.version)] as const),
    );
    expect((await inbox(ann))[0]?.task?.title).toBe('Sign-in page');

    await admin.query(`UPDATE core.projects SET visibility = 'private' WHERE id = $1`, [project.id]);
    expect([await read(ann), await unread(ann)]).toEqual([[], 0]);
    await admin.query(`UPDATE core.projects SET visibility = 'org' WHERE id = $1`, [project.id]);
    expect(await unread(ann)).toBe(1);
    const { version } = renamed.body as TaskDetail;
    const url = `${base}/tasks/${task.id}`;
    expect((await owner.b.send('DELETE', url, undefined, ifMatch(version))).status).toBe(200);
    expect([await read(ann), await unread(ann)]).toEqual([[], 0]);
  });
});

describe('preferences', () => {
  const list = async (b: Browser) =>
    (await b.get(`${base}/notification-preferences`)).body.data as Preference[];

  test('start with sensible values and are of one person', async () => {
    const defaults = Object.entries(notificationDefaults).map(([type, channels]) => ({ type, ...channels }));
    expect(await list(ann.b)).toEqual(defaults);
    await prefer(ann, 'comment.created', false, true);
    await prefer(ann, 'comment.created', true, false);
    expect((await list(ann.b)).find((one) => one.type === 'comment.created')).toEqual({
      ...{ type: 'comment.created', inApp: true, email: false },
    });
    expect(await list(owner.b)).toEqual(defaults);
    const url = `${base}/notification-preferences`;
    expect((await ann.b.send('PUT', `${url}/unknown`, { inApp: true, email: true })).status).toBe(400);
    expect((await ann.b.send('PUT', `${url}/task.assigned`, { email: true })).status).toBe(400);
  });
});

describe('emails', () => {
  const about = /Olivia Owner|New notifications/;
  const emailed = () =>
    vi.waitFor(
      async () => {
        const waiting = `core.outbox_events e WHERE e.org_id = $1 AND e.type = 'notification.created'
          AND NOT EXISTS (SELECT FROM core.processed_events p
            WHERE p.consumer = 'notification-email' AND p.event_id = e.id)`;
        expect(await count(waiting, [org.id])).toBe(0);
      },
      { timeout: 15_000, interval: 50 },
    );

  test('say what happened and link to it, without what was written', async () => {
    const task = await createTask({ title: 'Pay at evil.example now' });
    await comment(task.id, 'The password is swordfish', [ann]);
    const mail = await mailTo(ann.email, about);
    // The title comes from a person, so nothing in it may turn into a link.
    expect(mail.Subject).toBe(`Olivia Owner mentioned you in ${task.key} Pay at evil\u2024example now`);
    expect(mail.Text).toContain(`${webUrl}/orgs/${org.id}/tasks/${task.id}`);
    expect(mail.Text).toContain(`${webUrl}/orgs/${org.id}/settings/notifications`);
    expect(mail.Text).not.toContain('swordfish');
    expect(mail.Text).not.toContain('evil.example');
  });

  test('gather what happened in the meantime, and leave out what was read', async () => {
    const [first, second, third] = [
      await createTask({ title: 'One', assigneeUserId: ann.userId }),
      await createTask({ title: 'Two', assigneeUserId: ann.userId }),
      await createTask({ title: 'Three', assigneeUserId: ann.userId }),
    ];
    const news = await inbox(ann);
    const seen = news.find((one) => one.task?.id === second.id);
    await ann.b.send('PUT', `${base}/notifications/${seen?.id}/read`);
    await emailed();
    const all = (await mails(ann.email)).map((mail) => mail.Text).join('\n');
    for (const { id } of [first, third]) expect(all.split(`/tasks/${id}`)).toHaveLength(2);
    expect(all).not.toContain(second.id);
    expect((await mails(ann.email)).length).toBeLessThanOrEqual(2);
  });

  test('are not sent for what someone chose to see only in the product, or can no longer open', async () => {
    const ben = await addMember(app, org, 'member');
    await prefer(ann, 'task.assigned', true, false);
    await prefer(ben, 'task.assigned', false, true);
    await createTask({ assigneeUserId: ann.userId });
    const { id } = await createTask({ assigneeUserId: ben.userId });
    expect(await inbox(ben)).toEqual([]);
    expect(await types(ann)).toEqual(['task.assigned']);
    expect((await mailTo(ben.email, about)).Text).toContain(id);

    const eve = await addMember(app, org, 'member');
    await createTask({ title: 'Secret', assigneeUserId: eve.userId });
    await settled();
    await admin.query(`UPDATE core.projects SET visibility = 'private' WHERE id = $1`, [project.id]);
    await emailed();
    expect(await mails(eve.email)).toEqual([]);
    expect(await mails(ann.email)).toEqual([]);
  });

  test('are repeated after a failed attempt, but never sent twice, and list at most 20 things', async () => {
    // A type that is emailed, but made without the event that would make the worker send it.
    await admin.query(
      `INSERT INTO core.notifications
         (org_id, recipient_user_id, type, dedupe_key, data, project_id, actor_user_id, in_app, email)
       SELECT $1, $2, 'project.added', gen_random_uuid(), '{}', $3, $4, true, true FROM generate_series(1, 25)`,
      [org.id, ann.userId, project.id, owner.userId],
    );
    const sent: { id: string; to: string; subject: string; text: string }[] = [];
    let failing = true;
    const mailer = {
      send: (mail: (typeof sent)[number]) => {
        sent.push(mail);
        return failing ? Promise.reject(new Error('mail server down')) : Promise.resolve();
      },
    } as unknown as Mailer;
    const consumer = new NotificationEmail(db, mailer, webUrl, 0);
    const event = (): DomainEvent => ({
      ...{ id: randomUUID(), type: 'notification.created', orgId: org.id, aggregateId: randomUUID() },
      ...{ aggregateVersion: null, payload: { recipientUserId: ann.userId, inApp: true, email: true } },
      ...{ traceContext: null, occurredAt: new Date().toISOString() },
    });
    const [first, second] = [event(), event()];
    await expect(consumer.deliver(first)).rejects.toThrow('mail server down');
    failing = false;
    await consumer.deliver(second); // finds nothing left
    await consumer.deliver(first);
    expect(sent).toHaveLength(2);
    expect(sent[1]).toEqual(sent[0]);
    expect(sent[0]).toMatchObject({ id: first.id, to: ann.email });
    expect(sent[0]?.text.match(/added you to the project/g)).toHaveLength(20);
    expect(sent[0]?.text).toContain('There are more in the product.');

    // What someone reads between two attempts no longer needs an email.
    await createTask({ assigneeUserId: ann.userId });
    await settled();
    const third = event();
    failing = true;
    await expect(consumer.deliver(third)).rejects.toThrow('mail server down');
    await admin.query('UPDATE core.notifications SET read_at = now() WHERE recipient_user_id = $1', [
      ann.userId,
    ]);
    await consumer.deliver(third);
    expect(sent).toHaveLength(3);
  });
});
