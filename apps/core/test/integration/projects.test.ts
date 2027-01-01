import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type {
  Milestone,
  Project,
  ProjectDetail,
  ProjectPermission,
  TaskDetail,
  Upload,
  WorkflowStatus,
} from '@saas/contracts';
import { beforeAll, describe, expect, test, vi } from 'vitest';

import {
  readOrgAccess,
  readProjectPermissions,
  readVisibleProjectIds,
  whoCanOpen,
} from '../../src/modules/access/index.js';
import { buildOpenApi } from '../../src/platform/http/openapi.js';
import {
  addMember,
  admin,
  count,
  createOrgWithRoles,
  everyPage,
  ifMatch,
  joinProject,
  openCoreDb,
  setLimit,
  startApi,
  startWorker,
  type Browser,
  type Org,
} from './support.js';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type Person = Awaited<ReturnType<typeof addMember>>;

let app: NestFastifyApplication;
let org: Org;
let base: string;
let owner: Person;

beforeAll(async () => {
  [app] = await Promise.all([startApi(), startWorker()]);
  org = await createOrgWithRoles();
  base = `/v1/orgs/${org.id}`;
  await Promise.all([setLimit(org.id, 'seats', null), setLimit(org.id, 'projects', null)]);
  owner = await addMember(app, org, 'owner', 'Olivia Owner');
});

const createProject = async (b: Browser, input: object = {}, path = base): Promise<ProjectDetail> => {
  const answer = await b.post(`${path}/projects`, { name: 'Website relaunch', ...input });
  expect(answer.status, JSON.stringify(answer.body)).toBe(201);
  return answer.body as ProjectDetail;
};
const createTask = async (b: Browser, projectId: string, input: object = {}): Promise<TaskDetail> => {
  const answer = await b.post(`${base}/projects/${projectId}/tasks`, { title: 'Task', ...input });
  expect(answer.status, JSON.stringify(answer.body)).toBe(201);
  return answer.body as TaskDetail;
};
const statusesOf = async (projectId: string) =>
  (await owner.b.get(`${base}/projects/${projectId}/statuses`)).body.data as WorkflowStatus[];

/** Every route that acts inside a project, and the one permission it needs there. Written out by hand on purpose. */
const p = 'projects/{projectId}';
const t = 'tasks/{taskId}';
const named = { name: 'Changed' };
const matrix: { route: string; needs: ProjectPermission; body?: (ids: Ids) => object }[] = [
  { route: `GET ${p}`, needs: 'project.read' },
  { route: `PATCH ${p}`, needs: 'project.update', body: () => named },
  { route: `DELETE ${p}`, needs: 'project.delete' },
  { route: `GET ${p}/members`, needs: 'project.read' },
  {
    route: `PUT ${p}/members/{userId}`,
    needs: 'project.manage_members',
    body: () => ({ roleId: org.roles.project_viewer }),
  },
  { route: `DELETE ${p}/members/{userId}`, needs: 'project.manage_members' },
  { route: `GET ${p}/teams`, needs: 'project.read' },
  {
    route: `PUT ${p}/teams/{teamId}`,
    needs: 'project.manage_members',
    body: () => ({ roleId: org.roles.project_viewer }),
  },
  { route: `DELETE ${p}/teams/{teamId}`, needs: 'project.manage_members' },
  { route: `GET ${p}/milestones`, needs: 'project.read' },
  { route: `POST ${p}/milestones`, needs: 'milestone.manage', body: () => named },
  { route: `PATCH ${p}/milestones/{milestoneId}`, needs: 'milestone.manage', body: () => named },
  { route: `DELETE ${p}/milestones/{milestoneId}`, needs: 'milestone.manage' },
  { route: `GET ${p}/statuses`, needs: 'project.read' },
  {
    route: `POST ${p}/statuses`,
    needs: 'workflow.manage',
    body: () => ({ name: randomUUID().slice(0, 8), category: 'todo' }),
  },
  {
    route: `PUT ${p}/statuses/{statusId}`,
    needs: 'workflow.manage',
    body: () => ({ name: randomUUID().slice(0, 8), category: 'todo' }),
  },
  {
    route: `PUT ${p}/status-order`,
    needs: 'workflow.manage',
    body: ({ statusIds }) => ({ statusIds: [...statusIds].reverse() }),
  },
  { route: `DELETE ${p}/statuses/{statusId}`, needs: 'workflow.manage' },
  { route: `GET ${p}/board`, needs: 'project.read' },
  { route: `GET ${p}/summary`, needs: 'project.read' },
  { route: `GET ${p}/activity`, needs: 'project.read' },
  { route: `POST ${p}/tasks`, needs: 'task.create', body: () => ({ title: 'New' }) },
  { route: `GET ${t}`, needs: 'project.read' },
  { route: `PATCH ${t}`, needs: 'task.update', body: () => ({ title: 'Changed' }) },
  { route: `DELETE ${t}`, needs: 'task.delete' },
  { route: `POST ${t}/move`, needs: 'task.update', body: ({ statusId }) => ({ statusId }) },
  { route: `GET ${t}/activity`, needs: 'project.read' },
  { route: `PUT ${t}/labels/{labelId}`, needs: 'task.update' },
  { route: `DELETE ${t}/labels/{labelId}`, needs: 'task.update' },
  { route: `PUT ${t}/blockers/{blockerId}`, needs: 'task.update' },
  { route: `DELETE ${t}/blockers/{blockerId}`, needs: 'task.update' },
  { route: `PUT ${t}/watch`, needs: 'project.read' },
  { route: `DELETE ${t}/watch`, needs: 'project.read' },
  { route: `GET ${t}/comments`, needs: 'project.read' },
  { route: `POST ${t}/comments`, needs: 'comment.create', body: () => ({ body: 'Hello' }) },
  // The comment and the file below belong to someone else.
  { route: `DELETE ${t}/comments/{commentId}`, needs: 'comment.moderate' },
  { route: `GET ${t}/attachments`, needs: 'project.read' },
  {
    route: `POST ${t}/attachments`,
    needs: 'attachment.create',
    body: () => ({ fileName: 'a.txt', sizeBytes: 5 }),
  },
  { route: `GET ${t}/attachments/{attachmentId}/download`, needs: 'project.read' },
  { route: `DELETE ${t}/attachments/{attachmentId}`, needs: 'comment.moderate' },
];
/** Only for the person who wrote or uploaded it, so tested by themselves. */
const personal = [`PATCH ${t}/comments/{commentId}`, `POST ${t}/attachments/{attachmentId}/complete`];

type IdName =
  | ('projectId' | 'taskId' | 'blockerId' | 'milestoneId' | 'statusId' | 'commentId' | 'attachmentId')
  | ('labelId' | 'teamId' | 'userId');
type Ids = Record<IdName, string> & { statusIds: string[] };
/** One of everything inside a new project. */
async function furnish(visibility: 'org' | 'private'): Promise<Ids> {
  const { id: projectId } = await createProject(owner.b, { visibility });
  const [task, blocker] = [await createTask(owner.b, projectId), await createTask(owner.b, projectId)];
  const path = `${base}/tasks/${task.id}`;
  const make = async (url: string, body: object) => {
    const answer = await owner.b.post(url, body);
    expect(answer.status, JSON.stringify(answer.body)).toBe(201);
    return answer.body as { id: string } & Pick<Upload, 'attachment'>;
  };
  const project = `${base}/projects/${projectId}`;
  const [milestone, status, comment, file, label, team] = await Promise.all([
    make(`${project}/milestones`, { name: 'Beta' }),
    make(`${project}/statuses`, { name: 'Review', category: 'in_progress' }),
    make(`${path}/comments`, { body: 'First' }),
    make(`${path}/attachments`, { fileName: 'a.txt', sizeBytes: 5 }),
    make(`${base}/labels`, { name: randomUUID(), color: '#112233' }),
    make(`${base}/teams`, { name: randomUUID() }),
  ]);
  const colleague = await addMember(app, org, 'member');
  await joinProject(org, projectId, colleague.userId, 'project_viewer');
  await owner.b.send('PUT', `${project}/teams/${team.id}`, { roleId: org.roles.project_viewer });
  await owner.b.send('PUT', `${path}/labels/${label.id}`);
  await owner.b.send('PUT', `${path}/blockers/${blocker.id}`);
  return {
    projectId,
    taskId: task.id,
    blockerId: blocker.id,
    milestoneId: milestone.id,
    statusId: status.id,
    commentId: comment.id,
    attachmentId: file.attachment.id,
    labelId: label.id,
    teamId: team.id,
    userId: colleague.userId,
    statusIds: (await statusesOf(projectId)).map((entry) => entry.id),
  };
}
const call = async (b: Browser, route: string, ids: Ids, body?: (ids: Ids) => object) => {
  const [method = '', path = ''] = route.split(' ');
  const url = `${base}/${path.replace(/\{(\w+)\}/g, (_, name: string) => ids[name as IdName])}`;
  const version = async () => {
    if (method !== 'PATCH') return 0;
    const [table, id] = path.includes('milestoneId')
      ? ['milestones', ids.milestoneId]
      : path.includes('taskId')
        ? ['tasks', ids.taskId]
        : ['projects', ids.projectId];
    const { rows } = await admin.query<{ version: number }>(
      `SELECT version FROM core.${table} WHERE id = $1`,
      [id],
    );
    return rows[0]?.version ?? 0;
  };
  return await b.send(method as Method, url, body?.(ids), ifMatch(await version()));
};

describe('who may do what inside a project', () => {
  const roles = ['project_manager', 'team_lead', 'developer', 'project_viewer'] as const;
  const held = {} as Record<(typeof roles)[number], Set<string>>;
  const people = {} as Record<(typeof roles)[number], Person>;
  let outsider: Person;

  beforeAll(async () => {
    for (const role of roles) {
      people[role] = await addMember(app, org, 'member');
      const { rows } = await admin.query<{ permission_key: string }>(
        'SELECT permission_key FROM core.role_permissions WHERE role_id = $1',
        [org.roles[role]],
      );
      held[role] = new Set(rows.map((row) => row.permission_key));
    }
    outsider = await addMember(app, org, 'member');
  });

  test('the matrix covers every route inside a project', () => {
    const documented = Object.entries(buildOpenApi(app).paths)
      .filter(([path]) => /\{(projectId|taskId)\}/.test(path))
      .flatMap(([path, item]) =>
        Object.keys(item).map((method) => `${method.toUpperCase()} ${path.replace('/v1/orgs/{orgId}/', '')}`),
      );
    expect(documented.sort()).toEqual([...matrix.map(({ route }) => route), ...personal].sort());
  });

  test.each(matrix)('$route needs $needs', async ({ route, needs, body }) => {
    let ids = await furnish('private');
    const join = () =>
      Promise.all(roles.map((role) => joinProject(org, ids.projectId, people[role].userId, role)));
    await join();
    const hidden = await call(outsider.b, route, ids, body);
    expect([hidden.status, hidden.body.code]).toEqual([404, 'not_found']);
    // Those who may not go first, as the others change or delete what this is about.
    for (const role of roles.filter((name) => !held[name].has(needs))) {
      expect((await call(people[role].b, route, ids, body)).status, role).toBe(403);
    }
    for (const role of roles.filter((name) => held[name].has(needs))) {
      const answer = await call(people[role].b, route, ids, body);
      // 422 is a download of a file that is not scanned yet. The permission check comes first.
      const fine = route.endsWith('/download') ? [422] : [200, 201];
      expect(fine, `${role}: ${JSON.stringify(answer.body)}`).toContain(answer.status);
      if (route.startsWith('DELETE')) {
        ids = await furnish('private');
        await join();
      }
    }
  });

  test('an open project can be read by others but not changed', async () => {
    const ids = await furnish('org');
    for (const { route, needs, body } of matrix) {
      const { status } = await call(outsider.b, route, ids, body);
      if (needs === 'project.read') expect([200, 422], route).toContain(status);
      else expect(status, route).toBe(403);
    }
  });

  test('an archived project can be read and managed, but its work stands still', async () => {
    const ids = await furnish('org');
    const url = `${base}/projects/${ids.projectId}`;
    const archived = await owner.b.send('PATCH', url, { archived: true }, ifMatch(1));
    expect(archived.body.archivedAt).not.toBeNull();
    const still = ['project.read', 'project.update', 'project.delete', 'project.manage_members'];
    const routes = matrix.filter(({ route }) => !/^(DELETE|PATCH) projects\/\{projectId\}$/.test(route));
    for (const { route, needs, body } of routes) {
      const answer = await call(owner.b, route, ids, body);
      if (still.includes(needs)) expect([200, 422], route).toContain(answer.status);
      else
        expect([answer.status, answer.body.detail], route).toEqual([422, expect.stringMatching(/archived/)]);
    }
    const listed = async (query: string) =>
      (await everyPage<Project>(owner.b, `${base}/projects${query}`)).map((project) => project.id);
    expect(await listed('')).not.toContain(ids.projectId);
    expect(await listed('?archived=true')).toContain(ids.projectId);
    const restored = await owner.b.send('PATCH', url, { archived: false }, ifMatch(2));
    expect(restored.body.archivedAt).toBeNull();
    expect((await call(owner.b, `POST ${t}/comments`, ids, () => ({ body: 'Back' }))).status).toBe(201);
  });
});

describe('creating a project', () => {
  test('makes its creator manager and lead, with a board ready to use', async () => {
    const { b, userId } = await addMember(app, org, 'member', 'Priya');
    const project = await createProject(b, { name: 'Website relaunch', visibility: 'private' });
    expect(project).toMatchObject({
      lead: { userId, displayName: 'Priya' },
      status: 'active',
      tasks: { open: 0, closed: 0 },
      version: 1,
    });
    expect(project.permissions).toContain('project.delete');
    const statuses = await b.get(`${base}/projects/${project.id}/statuses`);
    expect((statuses.body.data as WorkflowStatus[]).map((status) => status.name)).toEqual([
      'Backlog',
      'To do',
      'In progress',
      'Done',
    ]);
    const { rows } = await admin.query(
      'SELECT action, actor_user_id FROM core.audit_logs WHERE target_id = $1',
      [project.id],
    );
    expect(rows).toEqual([{ action: 'project.created', actor_user_id: userId }]);
    expect(
      await count(`core.outbox_events WHERE type = 'project.created' AND aggregate_id = $1`, [project.id]),
    ).toBe(1);
  });

  test('finds a free key, also for simultaneous requests, and refuses a taken one', async () => {
    const own = await createOrgWithRoles();
    await setLimit(own.id, 'projects', null);
    const { b } = await addMember(app, own, 'owner');
    const path = `/v1/orgs/${own.id}`;
    const made = await Promise.all(Array.from({ length: 6 }, () => createProject(b, {}, path)));
    expect(made.map((project) => project.key).sort()).toEqual(['WR', 'WR2', 'WR3', 'WR4', 'WR5', 'WR6']);
    await createProject(b, { key: 'MINE' }, path);
    const taken = await b.post(`${path}/projects`, { name: 'Other', key: 'MINE' });
    expect(taken.body).toMatchObject({ status: 409, detail: 'Another project already uses that key' });
    expect((await b.post(`${path}/projects`, { name: 'Other', key: 'lower' })).status).toBe(400);
  });

  test('stops at the limit of the plan, also for simultaneous requests', async () => {
    const own = await createOrgWithRoles();
    const { b } = await addMember(app, own, 'owner');
    const answers = await Promise.all(
      Array.from({ length: 5 }, () => b.post(`/v1/orgs/${own.id}/projects`, { name: 'P' })),
    );
    expect(answers.map((answer) => answer.status).sort()).toEqual([201, 201, 201, 403, 403]);
    const usage = await b.get(`/v1/orgs/${own.id}/usage`);
    expect(usage.body.used.projects).toBe(3);
    const made = answers.find((answer) => answer.status === 201)?.body as Project;
    await b.send('DELETE', `/v1/orgs/${own.id}/projects/${made.id}`);
    expect((await b.post(`/v1/orgs/${own.id}/projects`, { name: 'P' })).status).toBe(201);
  });

  test('refuses dates in the wrong order', async () => {
    const answer = await owner.b.post(`${base}/projects`, {
      name: 'P',
      startDate: '2027-03-01',
      dueDate: '2027-02-01',
    });
    expect(answer.body).toMatchObject({ code: 'rule_violated', detail: expect.stringMatching(/due date/) });
  });
});

describe('changing a project', () => {
  test('two people editing: the second is told, not overwritten', async () => {
    const { id } = await createProject(owner.b);
    const edit = (body: object, headers = ifMatch(1)) =>
      owner.b.send('PATCH', `${base}/projects/${id}`, body, headers);
    const first = await edit({ name: 'New name', dueDate: '2027-06-30' });
    expect(first.body).toMatchObject({ name: 'New name', dueDate: '2027-06-30', version: 2 });
    expect((await edit({ name: 'Late' })).status).toBe(412);
    expect((await edit({ name: 'Blind' }, {})).status).toBe(428);
    expect((await edit({ dueDate: null }, ifMatch(2))).body).toMatchObject({
      name: 'New name',
      dueDate: null,
    });
    expect((await edit({ key: 'OTHER' }, ifMatch(3))).status).toBe(400);
  });

  test('its lead must be able to open it', async () => {
    const { id } = await createProject(owner.b, { visibility: 'private' });
    const { userId } = await addMember(app, org, 'member');
    const lead = (version: number, body: object = { leadUserId: userId }) =>
      owner.b.send('PATCH', `${base}/projects/${id}`, body, ifMatch(version));
    expect((await lead(1)).body.code).toBe('invalid_reference');
    // Open to all, they can lead it. Then it cannot be closed to them.
    expect((await lead(1, { leadUserId: userId, visibility: 'org' })).body.lead.userId).toBe(userId);
    expect((await lead(2, { visibility: 'private' })).body.code).toBe('invalid_reference');
    await joinProject(org, id, userId, 'developer');
    expect((await lead(2, { visibility: 'private' })).status).toBe(200);
  });

  test('nobody can close a project to themselves', async () => {
    const { id } = await createProject(owner.b, { visibility: 'org' });
    const permissions = ['project.update'];
    const { id: roleId } = (
      await owner.b.post(`${base}/roles`, { scope: 'project', name: randomUUID(), permissions })
    ).body as { id: string };
    const { b, userId } = await addMember(app, org, 'member');
    await owner.b.send('PUT', `${base}/projects/${id}/members/${userId}`, { roleId });
    const change = (body: object) => b.send('PATCH', `${base}/projects/${id}`, body, ifMatch(1));
    // They may change it, and see it only because it is open to all.
    expect((await change({ visibility: 'private' })).body.detail).toMatch(/no longer see/);
    expect((await change({ name: 'New name' })).status).toBe(200);
  });

  test('a deleted project is gone with everything in it, and keeps its key', async () => {
    const project = await createProject(owner.b);
    const task = await createTask(owner.b, project.id, { title: 'Findable zebra' });
    expect((await owner.b.send('DELETE', `${base}/projects/${project.id}`)).status).toBe(200);
    for (const url of [`projects/${project.id}`, `tasks/${task.id}`, `tasks/${task.id}/comments`]) {
      expect((await owner.b.get(`${base}/${url}`)).status, url).toBe(404);
    }
    expect((await owner.b.get(`${base}/tasks?q=zebra`)).body.data).toEqual([]);
    expect((await owner.b.get(`${base}/tasks?q=${task.key}`)).body.data).toEqual([]);
    expect((await owner.b.post(`${base}/projects`, { name: 'P', key: project.key })).status).toBe(409);
  });
});

test('the list shows exactly the projects that someone can open', async () => {
  const own = await createOrgWithRoles();
  await Promise.all([setLimit(own.id, 'projects', null), setLimit(own.id, 'seats', null)]);
  const boss = await addMember(app, own, 'owner');
  const path = `/v1/orgs/${own.id}`;
  const { id: teamId } = (await boss.b.post(`${path}/teams`, { name: 'T' })).body as { id: string };
  const custom = async (scope: string, permissions: string[]) =>
    ((await boss.b.post(`${path}/roles`, { scope, name: randomUUID(), permissions })).body as { id: string })
      .id;
  // A role without project.read opens nothing, whatever else it holds.
  const blind = await custom('project', ['task.update']);
  const narrow = await custom('org', ['org.read']);
  const people = [
    boss,
    await addMember(app, own, 'member'),
    await addMember(app, own, 'viewer'),
    await addMember(app, own, { id: narrow }),
    await addMember(app, own, { id: narrow }),
  ];
  for (const person of people.slice(1, 4)) {
    await boss.b.send('PUT', `${path}/teams/${teamId}/members/${person.userId}`, {});
  }
  const projects: ProjectDetail[] = [];
  for (let n = 0; n < 16; n++) {
    const project = await createProject(
      boss.b,
      { name: `Project ${n}`, visibility: n % 2 ? 'org' : 'private' },
      path,
    );
    projects.push(project);
    const url = `${path}/projects/${project.id}`;
    const roleId = n % 8 >= 6 ? blind : own.roles.developer;
    if (n & 2) await boss.b.send('PUT', `${url}/members/${people[4]?.userId ?? ''}`, { roleId });
    if (n & 4) await boss.b.send('PUT', `${url}/teams/${teamId}`, { roleId });
  }
  const db = openCoreDb();
  for (const { b, userId } of people) {
    const listed = await everyPage<Project>(b, `${path}/projects`);
    const opened: string[] = [];
    for (const { id } of projects)
      if ((await b.get(`${path}/projects/${id}`)).status === 200) opened.push(id);
    expect(listed.map((project) => project.id).sort()).toEqual(opened.sort());
    // Tasks are found through this list, and notifications and live updates through the check for several people.
    // All of them have to agree with the check for one project.
    await db.tenant({ orgId: own.id, userId }, async (tx) => {
      const access = await readOrgAccess(tx, own.id, userId);
      if (!access) throw new Error('not a member');
      const visible = await readVisibleProjectIds(tx, access);
      for (const { id } of projects) {
        const permissions = await readProjectPermissions(tx, access, id);
        expect(visible.includes(id), id).toBe(permissions.size > 0);
        const everyone = people.map((person) => person.userId);
        const readers = await whoCanOpen(tx, own.id, id, [...everyone, randomUUID()]);
        expect(readers.has(userId), id).toBe(permissions.size > 0);
        expect([...readers].every((reader) => everyone.includes(reader))).toBe(true);
      }
    });
  }
  const mine = await everyPage<Project>(boss.b, `${path}/projects?mine=true&sort=-createdAt`);
  expect(mine.map((project) => project.name)).toEqual(projects.map((project) => project.name).reverse());
  const found = await boss.b.get(`${path}/projects?q=ject 1`);
  expect(found.body.data).toHaveLength(7); // 1 and 10 to 15
  await boss.b.send('PATCH', `${path}/projects/${projects[3]?.id}`, { status: 'paused' }, ifMatch(1));
  const paused = (await boss.b.get(`${path}/projects?status=paused`)).body.data as Project[];
  expect(paused.map((project) => project.name)).toEqual(['Project 3']);
});

describe('who belongs to a project', () => {
  const setRole = (b: Browser, projectId: string, userId: string, roleId: string) =>
    b.send('PUT', `${base}/projects/${projectId}/members/${userId}`, { roleId });

  test('nobody gives or takes what they may not do there themselves', async () => {
    const { id } = await createProject(owner.b, { visibility: 'private' });
    const roleId = (
      await owner.b.post(`${base}/roles`, {
        scope: 'project',
        name: randomUUID(),
        permissions: ['project.read', 'project.manage_members'],
      })
    ).body.id as string;
    const [helper, manager, guest] = await Promise.all([
      addMember(app, org, 'member'),
      addMember(app, org, 'member'),
      addMember(app, org, 'member'),
    ]);
    expect((await setRole(owner.b, id, helper.userId, roleId)).status).toBe(200);
    expect((await setRole(owner.b, id, manager.userId, org.roles.project_manager)).status).toBe(200);

    const raise = await setRole(helper.b, id, helper.userId, org.roles.project_manager);
    expect([raise.status, raise.body.detail]).toEqual([403, expect.stringContaining('project.delete')]);
    expect((await setRole(helper.b, id, guest.userId, org.roles.developer)).status).toBe(403);
    expect((await setRole(helper.b, id, manager.userId, roleId)).status).toBe(403);
    expect((await helper.b.send('DELETE', `${base}/projects/${id}/members/${manager.userId}`)).status).toBe(
      403,
    );
    expect((await setRole(helper.b, id, guest.userId, roleId)).status).toBe(200);

    const { id: teamId } = (await owner.b.post(`${base}/teams`, { name: randomUUID() })).body as {
      id: string;
    };
    const team = (b: Browser, role: string) =>
      b.send('PUT', `${base}/projects/${id}/teams/${teamId}`, { roleId: role });
    expect((await team(helper.b, org.roles.developer)).status).toBe(403);
    expect((await team(manager.b, org.roles.developer)).status).toBe(200);
    // Taking something from the team, by giving it a smaller role instead.
    expect((await team(helper.b, roleId)).status).toBe(403);
    expect((await helper.b.send('DELETE', `${base}/projects/${id}/teams/${teamId}`)).status).toBe(403);
    // Only a role for projects, only for active members.
    expect((await setRole(owner.b, id, guest.userId, org.roles.admin)).body.code).toBe('invalid_reference');
    expect((await setRole(owner.b, id, randomUUID(), org.roles.developer)).status).toBe(404);
  });

  test('anyone can leave, and each change is in the audit log', async () => {
    const { id } = await createProject(owner.b, { visibility: 'private' });
    const { b, userId } = await addMember(app, org, 'member');
    await setRole(owner.b, id, userId, org.roles.project_viewer);
    await setRole(owner.b, id, userId, org.roles.project_viewer); // changes nothing, so it is not recorded
    expect((await b.send('DELETE', `${base}/projects/${id}/members/${userId}`)).status).toBe(200);
    expect((await b.get(`${base}/projects/${id}`)).status).toBe(404);
    const { rows } = await admin.query<{ action: string }>(
      'SELECT action FROM core.audit_logs WHERE target_id = $1 ORDER BY occurred_at, id',
      [id],
    );
    expect(rows.map((row) => row.action)).toEqual([
      'project.created',
      'project.member_set',
      'project.member_removed',
    ]);
  });

  test('work of someone who leaves goes back to the team', async () => {
    const open = await createProject(owner.b, { visibility: 'org' });
    const hidden = await createProject(owner.b, { visibility: 'private' });
    const { userId } = await addMember(app, org, 'member');
    const tasks: Record<string, TaskDetail> = {};
    for (const project of [open, hidden]) {
      await setRole(owner.b, project.id, userId, org.roles.developer);
      const done = (await statusesOf(project.id)).at(-1)?.id;
      const assigneeUserId = userId;
      tasks[`${project.id} open`] = await createTask(owner.b, project.id, { assigneeUserId });
      tasks[`${project.id} done`] = await createTask(owner.b, project.id, { assigneeUserId, statusId: done });
    }
    const version = async () =>
      ((await owner.b.get(`${base}/projects/${open.id}`)).body as ProjectDetail).version;
    await owner.b.send(
      'PATCH',
      `${base}/projects/${open.id}`,
      { leadUserId: userId },
      ifMatch(await version()),
    );
    const assignee = async (key: string) =>
      ((await owner.b.get(`${base}/tasks/${tasks[key]?.id ?? ''}`)).body as TaskDetail).assignee?.userId ??
      null;

    // Out of both projects: one of them they can still open.
    for (const { id } of [open, hidden]) {
      await owner.b.send('DELETE', `${base}/projects/${id}/members/${userId}`);
    }
    await vi.waitFor(async () => {
      expect(await assignee(`${hidden.id} open`)).toBeNull();
    }, 8_000);
    expect(await assignee(`${hidden.id} done`)).toBe(userId);
    expect(await assignee(`${open.id} open`)).toBe(userId);
    const history = await owner.b.get(`${base}/tasks/${tasks[`${hidden.id} open`]?.id ?? ''}/activity`);
    expect(history.body.data[0]).toMatchObject({
      actor: null,
      actorType: 'system',
      changes: { assigneeUserId: [userId, null] },
    });

    // Out of the organization.
    await owner.b.send('DELETE', `${base}/members/${userId}`);
    await vi.waitFor(async () => {
      expect(await assignee(`${open.id} open`)).toBeNull();
    }, 8_000);
    expect(await assignee(`${open.id} done`)).toBe(userId);
    await vi.waitFor(async () => {
      expect((await owner.b.get(`${base}/projects/${open.id}`)).body.lead).toBeNull();
    }, 8_000);
    expect(await count('core.task_watchers WHERE user_id = $1', [userId])).toBe(0);
  });
});

test('milestones count their tasks, and leave them behind when deleted', async () => {
  const { id } = await createProject(owner.b);
  const url = `${base}/projects/${id}/milestones`;
  const make = async (name: string, dueDate: string | null) =>
    (await owner.b.post(url, { name, dueDate })).body as Milestone;
  const [late, none, soon] = [
    await make('Late', '2027-09-01'),
    await make('Someday', null),
    await make('Soon', '2027-02-01'),
  ];
  for (const name of ['Perhaps', 'Never']) await make(name, null);
  expect((await everyPage<Milestone>(owner.b, url)).map((milestone) => milestone.name)).toEqual([
    'Soon',
    'Late',
    'Someday',
    'Perhaps',
    'Never',
  ]);
  const done = (await statusesOf(id)).at(-1)?.id;
  const task = await createTask(owner.b, id, { milestoneId: soon.id });
  await createTask(owner.b, id, { milestoneId: soon.id, statusId: done });
  const complete = await owner.b.send('PATCH', `${url}/${soon.id}`, { completed: true }, ifMatch(1));
  expect(complete.body).toMatchObject({ tasks: { open: 1, closed: 1 }, version: 2 });
  expect(complete.body.completedAt).not.toBeNull();

  expect((await owner.b.send('DELETE', `${url}/${soon.id}`)).status).toBe(200);
  expect((await owner.b.get(`${base}/tasks/${task.id}`)).body.milestoneId).toBeNull();
  // Not from another project, by any route.
  const other = await createProject(owner.b);
  const elsewhere = `${base}/projects/${other.id}/milestones/${late.id}`;
  expect((await owner.b.send('PATCH', elsewhere, { name: 'X' }, ifMatch(1))).status).toBe(404);
  expect((await owner.b.send('DELETE', elsewhere)).status).toBe(404);
  const misplaced = await owner.b.post(`${base}/projects/${other.id}/tasks`, {
    title: 'T',
    milestoneId: none.id,
  });
  expect(misplaced.body.detail).toBe('That milestone does not exist in this project');
});
