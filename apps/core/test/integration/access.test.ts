import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { orgPermissions, projectPermissions, type Permission } from '@saas/contracts';
import { beforeAll, describe, expect, test } from 'vitest';

import { readProjectPermissions } from '../../src/modules/access/index.js';
import type { OrgAccess } from '../../src/platform/http/access.js';
import { buildOpenApi } from '../../src/platform/http/openapi.js';
import {
  addMember,
  admin,
  Browser,
  count,
  createOrgWithRoles,
  newEmail,
  openCoreDb,
  setLimit,
  startApi,
  type BuiltInRole,
  type Org,
} from './support.js';

type Method = 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
type OrgRole = 'owner' | 'admin' | 'member' | 'viewer';
const orgRoles: OrgRole[] = ['owner', 'admin', 'member', 'viewer'];

let app: NestFastifyApplication;
let org: Org;
let other: Org;
let people: Record<OrgRole, Awaited<ReturnType<typeof addMember>>>;
let stranger: { b: Browser; userId: string };

beforeAll(async () => {
  app = await startApi();
  [org, other] = await Promise.all([createOrgWithRoles(), createOrgWithRoles()]);
  await Promise.all([setLimit(org.id, 'seats', null), setLimit(org.id, 'projects', null)]);
  const members = await Promise.all(
    orgRoles.map(async (role) => [role, await addMember(app, org, role)] as const),
  );
  people = Object.fromEntries(members) as typeof people;
  stranger = await addMember(app, other, 'owner');
});

const version = async (table: string, where: string, id: string) =>
  (await admin.query<{ version: number }>(`SELECT version FROM ${table} WHERE ${where} = $1`, [id])).rows[0]
    ?.version ?? 0;
const assign = async (b: Browser, userId: string, roleId: string, inOrg = org) =>
  b.send(
    'PUT',
    `/v1/orgs/${inOrg.id}/members/${userId}/role`,
    { roleId },
    { 'if-match': `"${await version('core.organization_members', 'user_id', userId)}"` },
  );
const createRole = (b: Browser, permissions: Permission[], scope = 'org', inOrg = org) =>
  b.post(`/v1/orgs/${inOrg.id}/roles`, { scope, name: `R ${randomUUID().slice(0, 8)}`, permissions });

test('code and database know the same permissions', async () => {
  const { rows } = await admin.query<{ key: string; scope: string }>(
    'SELECT key, scope FROM core.permissions',
  );
  const keys = (scope: string) =>
    rows
      .filter((row) => row.scope === scope)
      .map((row) => row.key)
      .sort();
  expect(keys('org')).toEqual([...orgPermissions].sort());
  expect(keys('project')).toEqual([...projectPermissions].sort());
});

/** Every organization route, who may use it, and a body that passes validation. Written out by hand on purpose. */
const all: OrgRole[] = ['owner', 'admin', 'member', 'viewer'];
const managers: OrgRole[] = ['owner', 'admin'];
const matrix: { route: string; allowed: OrgRole[]; body?: () => object; ends?: true }[] = [
  { route: 'GET /v1/orgs/{orgId}', allowed: ['owner', 'admin', 'member', 'viewer'] },
  { route: 'PATCH /v1/orgs/{orgId}', allowed: ['owner', 'admin'], body: () => ({ name: randomUUID() }) },
  {
    route: 'PATCH /v1/orgs/{orgId}/security',
    allowed: ['owner', 'admin'],
    body: () => ({ individualAnalyticsEnabled: true }),
  },
  {
    route: 'PATCH /v1/orgs/{orgId}/ai',
    allowed: ['owner', 'admin'],
    body: () => ({ memberCreditsPerMonth: 100 }),
  },
  { route: 'GET /v1/orgs/{orgId}/usage', allowed: ['owner', 'admin'] },
  { route: 'GET /v1/orgs/{orgId}/me', allowed: ['owner', 'admin', 'member', 'viewer'] },
  { route: 'GET /v1/orgs/{orgId}/roles', allowed: ['owner', 'admin', 'member', 'viewer'] },
  {
    route: 'POST /v1/orgs/{orgId}/roles',
    allowed: ['owner', 'admin'],
    body: () => ({ scope: 'org', name: randomUUID(), permissions: [] }),
  },
  {
    route: 'PATCH /v1/orgs/{orgId}/roles/{roleId}',
    allowed: ['owner', 'admin'],
    body: () => ({ name: 'Changed' }),
  },
  { route: 'DELETE /v1/orgs/{orgId}/roles/{roleId}', allowed: ['owner', 'admin'] },
  {
    route: 'PUT /v1/orgs/{orgId}/members/{userId}/role',
    allowed: ['owner', 'admin'],
    body: () => ({ roleId: org.roles.viewer }),
  },
  { route: 'DELETE /v1/orgs/{orgId}', allowed: ['owner'], ends: true },
  { route: 'DELETE /v1/orgs/{orgId}/me', allowed: all, ends: true },
  { route: 'GET /v1/orgs/{orgId}/members', allowed: all },
  { route: 'GET /v1/orgs/{orgId}/members/{userId}', allowed: all },
  {
    route: 'PATCH /v1/orgs/{orgId}/members/{userId}',
    allowed: managers,
    body: () => ({ status: 'suspended' }),
  },
  { route: 'DELETE /v1/orgs/{orgId}/members/{userId}', allowed: managers },
  { route: 'GET /v1/orgs/{orgId}/invitations', allowed: managers },
  {
    route: 'POST /v1/orgs/{orgId}/invitations',
    allowed: managers,
    body: () => ({ email: newEmail(), roleId: org.roles.viewer }),
  },
  { route: 'POST /v1/orgs/{orgId}/invitations/{invitationId}/resend', allowed: managers },
  { route: 'DELETE /v1/orgs/{orgId}/invitations/{invitationId}', allowed: managers },
  { route: 'GET /v1/orgs/{orgId}/teams', allowed: all },
  { route: 'POST /v1/orgs/{orgId}/teams', allowed: managers, body: () => ({ name: randomUUID() }) },
  { route: 'GET /v1/orgs/{orgId}/teams/{teamId}', allowed: all },
  { route: 'PATCH /v1/orgs/{orgId}/teams/{teamId}', allowed: managers, body: () => ({ name: 'T' }) },
  { route: 'DELETE /v1/orgs/{orgId}/teams/{teamId}', allowed: managers },
  { route: 'GET /v1/orgs/{orgId}/teams/{teamId}/members', allowed: all },
  { route: 'PUT /v1/orgs/{orgId}/teams/{teamId}/members/{userId}', allowed: managers, body: () => ({}) },
  { route: 'DELETE /v1/orgs/{orgId}/teams/{teamId}/members/{userId}', allowed: managers },
  // Everything inside a project answers 404 here, as these IDs are invented. projects.test.ts has the real matrix.
  ...[
    'GET /v1/orgs/{orgId}/projects',
    'GET /v1/orgs/{orgId}/projects/{projectId}',
    'DELETE /v1/orgs/{orgId}/projects/{projectId}',
    'GET /v1/orgs/{orgId}/projects/{projectId}/members',
    'DELETE /v1/orgs/{orgId}/projects/{projectId}/members/{userId}',
    'GET /v1/orgs/{orgId}/projects/{projectId}/teams',
    'DELETE /v1/orgs/{orgId}/projects/{projectId}/teams/{teamId}',
    'GET /v1/orgs/{orgId}/projects/{projectId}/milestones',
    'DELETE /v1/orgs/{orgId}/projects/{projectId}/milestones/{milestoneId}',
    'GET /v1/orgs/{orgId}/projects/{projectId}/statuses',
    'DELETE /v1/orgs/{orgId}/projects/{projectId}/statuses/{statusId}',
    'GET /v1/orgs/{orgId}/projects/{projectId}/board',
    'GET /v1/orgs/{orgId}/projects/{projectId}/summary',
    'GET /v1/orgs/{orgId}/projects/{projectId}/activity',
    'GET /v1/orgs/{orgId}/labels',
    'GET /v1/orgs/{orgId}/tasks',
    'GET /v1/orgs/{orgId}/tasks/{taskId}',
    'DELETE /v1/orgs/{orgId}/tasks/{taskId}',
    'GET /v1/orgs/{orgId}/tasks/{taskId}/activity',
    'PUT /v1/orgs/{orgId}/tasks/{taskId}/labels/{labelId}',
    'DELETE /v1/orgs/{orgId}/tasks/{taskId}/labels/{labelId}',
    'PUT /v1/orgs/{orgId}/tasks/{taskId}/blockers/{blockerId}',
    'DELETE /v1/orgs/{orgId}/tasks/{taskId}/blockers/{blockerId}',
    'PUT /v1/orgs/{orgId}/tasks/{taskId}/watch',
    'DELETE /v1/orgs/{orgId}/tasks/{taskId}/watch',
    'GET /v1/orgs/{orgId}/tasks/{taskId}/comments',
    'DELETE /v1/orgs/{orgId}/tasks/{taskId}/comments/{commentId}',
    'GET /v1/orgs/{orgId}/tasks/{taskId}/attachments',
    'POST /v1/orgs/{orgId}/tasks/{taskId}/attachments/{attachmentId}/complete',
    'GET /v1/orgs/{orgId}/tasks/{taskId}/attachments/{attachmentId}/download',
    'DELETE /v1/orgs/{orgId}/tasks/{taskId}/attachments/{attachmentId}',
  ].map((route) => ({ route, allowed: all })),
  ...(
    [
      ['PATCH /v1/orgs/{orgId}/projects/{projectId}', { name: 'P' }],
      ['PUT /v1/orgs/{orgId}/projects/{projectId}/members/{userId}', { roleId: randomUUID() }],
      ['PUT /v1/orgs/{orgId}/projects/{projectId}/teams/{teamId}', { roleId: randomUUID() }],
      ['POST /v1/orgs/{orgId}/projects/{projectId}/milestones', { name: 'M' }],
      ['PATCH /v1/orgs/{orgId}/projects/{projectId}/milestones/{milestoneId}', { name: 'M' }],
      ['POST /v1/orgs/{orgId}/projects/{projectId}/statuses', { name: 'S', category: 'todo' }],
      ['PUT /v1/orgs/{orgId}/projects/{projectId}/statuses/{statusId}', { name: 'S', category: 'todo' }],
      ['PUT /v1/orgs/{orgId}/projects/{projectId}/status-order', { statusIds: [randomUUID()] }],
      ['POST /v1/orgs/{orgId}/projects/{projectId}/tasks', { title: 'T' }],
      ['PATCH /v1/orgs/{orgId}/tasks/{taskId}', { title: 'T' }],
      ['POST /v1/orgs/{orgId}/tasks/{taskId}/move', { statusId: randomUUID() }],
      ['POST /v1/orgs/{orgId}/tasks/{taskId}/comments', { body: 'C' }],
      ['PATCH /v1/orgs/{orgId}/tasks/{taskId}/comments/{commentId}', { body: 'C' }],
      ['POST /v1/orgs/{orgId}/tasks/{taskId}/attachments', { fileName: 'a.txt', sizeBytes: 1 }],
    ] as [string, object][]
  ).map(([route, body]) => ({ route, allowed: all, body: () => body })),
  {
    route: 'POST /v1/orgs/{orgId}/projects',
    allowed: ['owner', 'admin', 'member'],
    body: () => ({ name: 'New project' }),
  },
  {
    route: 'POST /v1/orgs/{orgId}/labels',
    allowed: managers,
    body: () => ({ name: randomUUID(), color: '#112233' }),
  },
  {
    route: 'PUT /v1/orgs/{orgId}/labels/{labelId}',
    allowed: managers,
    body: () => ({ name: randomUUID(), color: '#112233' }),
  },
  { route: 'DELETE /v1/orgs/{orgId}/labels/{labelId}', allowed: managers },
  { route: 'GET /v1/orgs/{orgId}/audit-log', allowed: managers },
  { route: 'GET /v1/orgs/{orgId}/billing', allowed: managers },
  { route: 'GET /v1/orgs/{orgId}/billing/invoices', allowed: managers },
  { route: 'GET /v1/orgs/{orgId}/billing/invoices/{invoiceId}/links', allowed: managers },
  { route: 'GET /v1/orgs/{orgId}/billing/payments', allowed: managers },
  ...['POST checkout', 'POST plan-preview', 'PUT plan'].map((entry) => ({
    route: entry.replace(' ', ' /v1/orgs/{orgId}/billing/'),
    allowed: ['owner'] as OrgRole[],
    body: () => ({ plan: 'pro', interval: 'month' }),
  })),
  // Without a paid plan there is nothing to change, which is 404 for the owner.
  ...['portal', 'cancel', 'resume'].map((action) => ({
    route: `POST /v1/orgs/{orgId}/billing/${action}`,
    allowed: ['owner'] as OrgRole[],
  })),
  { route: 'GET /v1/orgs/{orgId}/notifications', allowed: all },
  { route: 'GET /v1/orgs/{orgId}/notifications/unread-count', allowed: all },
  {
    route: 'POST /v1/orgs/{orgId}/notifications/read-all',
    allowed: all,
    body: () => ({ upTo: randomUUID() }),
  },
  { route: 'PUT /v1/orgs/{orgId}/notifications/{notificationId}/read', allowed: all },
  { route: 'DELETE /v1/orgs/{orgId}/notifications/{notificationId}/read', allowed: all },
  { route: 'GET /v1/orgs/{orgId}/notification-preferences', allowed: all },
  {
    route: 'PUT /v1/orgs/{orgId}/notification-preferences/{type}',
    allowed: all,
    body: () => ({ inApp: true, email: true }),
  },
  // The viewer role does not include the assistant.
  ...[
    'GET /v1/orgs/{orgId}/ai',
    'POST /v1/orgs/{orgId}/ai/runs/{id}/cancel',
    'GET /v1/orgs/{orgId}/ai/conversations',
    'GET /v1/orgs/{orgId}/ai/conversations/{id}',
    'DELETE /v1/orgs/{orgId}/ai/conversations/{id}',
    'GET /v1/orgs/{orgId}/ai/proposals/{id}',
    'POST /v1/orgs/{orgId}/ai/proposals/{id}/reject',
    'GET /v1/orgs/{orgId}/ai/preferences',
  ].map((route) => ({ route, allowed: ['owner', 'admin', 'member'] as OrgRole[] })),
  {
    route: 'POST /v1/orgs/{orgId}/ai/runs',
    allowed: ['owner', 'admin', 'member'],
    body: () => ({ feature: 'prioritization', projectId: randomUUID() }),
  },
  {
    route: 'POST /v1/orgs/{orgId}/ai/proposals/{id}/accept',
    allowed: ['owner', 'admin', 'member'],
    body: () => ({ changes: [{ type: 'create_task', ref: 'a', title: 'A' }] }),
  },
  { route: 'GET /v1/orgs/{orgId}/ai/usage', allowed: managers },
  { route: 'POST /v1/orgs/{orgId}/ai/preferences', allowed: managers, body: () => ({ content: 'Be kind' }) },
  {
    route: 'PUT /v1/orgs/{orgId}/ai/preferences/{id}',
    allowed: managers,
    body: () => ({ content: 'Be kind' }),
  },
  { route: 'DELETE /v1/orgs/{orgId}/ai/preferences/{id}', allowed: managers },
];

const documentedRoutes = (): string[] =>
  Object.entries(buildOpenApi(app).paths)
    .filter(([path]) => path.includes('{orgId}'))
    .flatMap(([path, item]) =>
      Object.keys(item)
        .filter((key) => ['get', 'post', 'put', 'patch', 'delete'].includes(key))
        .map((method) => `${method.toUpperCase()} ${path}`),
    );
const call = (b: Browser, route: string, given: Record<string, string>, body?: object) => {
  const [method = '', path = ''] = route.split(' ');
  const ids: Record<string, string> = { type: 'task.assigned', ...given }; // the only one that is not an ID
  const url = path.replace(/\{(\w+)\}/g, (_, name: string) => ids[name] ?? randomUUID());
  return b.send(method as Method, url, body, { 'if-match': '"1"' });
};

describe('who may do what', () => {
  test('the matrix covers every organization route', () => {
    expect(documentedRoutes().sort()).toEqual(matrix.map(({ route }) => route).sort());
  });

  test('the API description names every parameter these routes need', () => {
    for (const [path, item] of Object.entries(buildOpenApi(app).paths)) {
      const names = (parameters: object[] = []) =>
        parameters.map((entry) => ('name' in entry ? entry.name : ''));
      const inPath = [...path.matchAll(/\{(\w+)\}/g)].map(([, name]) => name);
      for (const operation of [item.get, item.post, item.put, item.patch, item.delete]) {
        if (operation) expect(names(operation.parameters), path).toEqual(expect.arrayContaining(inPath));
      }
      if (item.patch) expect(names(item.patch.parameters), path).toContain('If-Match');
    }
  });

  test('the API description says which routes need a token', () => {
    const { components, paths } = buildOpenApi(app);
    expect(Object.keys(components?.securitySchemes ?? {})).toEqual(['bearer']);
    const open = Object.entries(paths).flatMap(([path, item]) =>
      [item.get, item.post, item.put, item.patch, item.delete].flatMap((operation) =>
        operation && !operation.security ? [path.split('/')[2]] : [],
      ),
    );
    expect(new Set(open)).toEqual(new Set(['auth', 'plans', 'webhooks', 'invitations']));
  });

  test.each(matrix)('$route', async ({ route, allowed, body, ends }) => {
    for (const role of orgRoles) {
      // A route that ends the organization or the membership gets one to spare.
      const target = ends ? await createOrgWithRoles() : org;
      if (ends) await addMember(app, target, 'owner');
      const { b } = ends ? await addMember(app, target, role) : people[role];
      const { status } = await call(b, route, { orgId: target.id }, body?.());
      if (allowed.includes(role)) expect([200, 201, 404, 412], `${role}: ${status}`).toContain(status);
      else expect(status, role).toBe(403);
    }
  });

  test('built-in roles hold what the design says', async () => {
    const all = [...orgPermissions].sort();
    const expected: Record<OrgRole, string[]> = {
      owner: all,
      admin: all.filter((key) => key !== 'org.delete' && key !== 'billing.manage'),
      member: ['ai.use', 'org.read', 'project.create', 'project.read_open'],
      viewer: ['analytics.read', 'org.read', 'project.read_open'],
    };
    for (const role of orgRoles) {
      expect((await people[role].b.get(`/v1/orgs/${org.id}/me`)).body.permissions).toEqual(expected[role]);
    }
  });
});

describe('another organization', () => {
  // Taken from the API description, so a new route is covered without anyone remembering to add it.
  test('looks like it does not exist, on every route', async () => {
    const routes = documentedRoutes();
    expect(routes.length).toBeGreaterThan(0);
    const ids = { orgId: org.id, roleId: org.roles.viewer, userId: people.viewer.userId };
    for (const route of routes) {
      const real = await call(stranger.b, route, ids);
      const invented = await call(stranger.b, route, { ...ids, orgId: randomUUID() });
      expect([real.status, real.body.code], route).toEqual([404, 'not_found']);
      expect({ ...real.body, requestId: '' }).toEqual({ ...invented.body, requestId: '' });
      expect((await call(stranger.b, route, { ...ids, orgId: 'x' })).status, route).toBe(404);
      expect((await call(new Browser(app), route, ids)).status, route).toBe(401);
    }
  });

  test('cannot be reached with its IDs from inside your own', async () => {
    const theirs = `/v1/orgs/${other.id}`;
    const team = (await stranger.b.post(`${theirs}/teams`, { name: 'Theirs' })).body as { id: string };
    const invitation = (
      await stranger.b.post(`${theirs}/invitations`, { email: newEmail(), roleId: other.roles.viewer })
    ).body as { id: string };
    const make = async (path: string, body: object) =>
      ((await stranger.b.post(`${theirs}${path}`, body)).body as { id: string }).id;
    const projectId = await make('/projects', { name: 'Theirs' });
    const taskId = await make(`/projects/${projectId}/tasks`, { title: 'Theirs' });
    const foreign = {
      projectId,
      taskId,
      blockerId: taskId,
      labelId: await make('/labels', { name: 'theirs', color: '#112233' }),
      milestoneId: await make(`/projects/${projectId}/milestones`, { name: 'Theirs' }),
      statusId: await make(`/projects/${projectId}/statuses`, { name: 'Theirs', category: 'todo' }),
      commentId: await make(`/tasks/${taskId}/comments`, { body: 'Theirs' }),
      attachmentId: randomUUID(),
      notificationId:
        (
          await admin.query<{ id: string }>(
            `INSERT INTO core.notifications (org_id, recipient_user_id, type, dedupe_key)
           VALUES ($1, $2, 'task.assigned', 'x') RETURNING id`,
            [other.id, stranger.userId],
          )
        ).rows[0]?.id ?? '',
      invoiceId:
        (
          await admin.query<{ id: string }>(
            `INSERT INTO core.invoices (org_id, provider_invoice_id, status, currency, issued_at,
               subtotal_minor, tax_minor, total_minor, amount_paid_minor)
             VALUES ($1, $2, 'open', 'usd', now(), 1, 0, 1, 0) RETURNING id`,
            [other.id, `in_${randomUUID()}`],
          )
        ).rows[0]?.id ?? '',
      roleId: other.roles.viewer,
      userId: stranger.userId,
      teamId: team.id,
      invitationId: invitation.id,
    };
    const routes = matrix.filter((entry) => /\{(?!orgId|type)/.test(entry.route));
    expect(routes.length).toBeGreaterThan(10);
    for (const { route, body } of routes) {
      const answer = await call(people.owner.b, route, { orgId: org.id, ...foreign }, body?.());
      expect(answer.status, route).toBe(404);
    }
    expect((await stranger.b.get(`${theirs}/teams/${team.id}`)).body).toEqual(team);
    const planted = await assign(people.owner.b, people.viewer.userId, other.roles.owner);
    expect(planted.body.code).toBe('invalid_reference');
    expect((await stranger.b.get(`/v1/orgs/${other.id}/me`)).body.role.name).toBe('Owner');
  });

  test('closes to a member who is suspended or removed, and to everyone when it is suspended or deleted', async () => {
    const closed = await createOrgWithRoles();
    const reads = async (sql: string) => {
      const { b, userId } = await addMember(app, closed, 'owner');
      await admin.query(sql, sql.includes('user_id') ? [closed.id, userId] : [closed.id]);
      return (await b.get(`/v1/orgs/${closed.id}/me`)).status;
    };
    const member = 'UPDATE core.organization_members';
    await addMember(app, closed, 'owner'); // the owner every organization must keep
    expect(await reads('SELECT $1::uuid')).toBe(200);
    expect(await reads(`${member} SET status = 'suspended' WHERE org_id = $1 AND user_id = $2`)).toBe(404);
    expect(
      await reads(`${member} SET status = 'removed', removed_at = now() WHERE org_id = $1 AND user_id = $2`),
    ).toBe(404);
    expect(await reads(`UPDATE core.organizations SET status = 'suspended' WHERE id = $1`)).toBe(404);
    expect(
      await reads(`UPDATE core.organizations SET status = 'active', deleted_at = now() WHERE id = $1`),
    ).toBe(404);
  });
});

describe('raising your own rights', () => {
  test('nobody can create a role with more than they hold', async () => {
    const answer = await createRole(people.admin.b, ['org.read', 'billing.manage']);
    expect(answer.status).toBe(403);
    expect(answer.body.detail).toContain('billing.manage');
    expect((await createRole(people.owner.b, ['org.read', 'billing.manage'])).status).toBe(201);
  });

  test('an admin can neither make an owner nor remove one', async () => {
    for (const target of [people.admin, people.viewer]) {
      expect((await assign(people.admin.b, target.userId, org.roles.owner)).status).toBe(403);
    }
    expect((await assign(people.admin.b, people.owner.userId, org.roles.viewer)).status).toBe(403);
  });

  test('role.manage alone gives nothing else', async () => {
    const { id } = (await createRole(people.owner.b, ['org.read', 'role.manage'])).body as { id: string };
    const { b } = await addMember(app, org, { id });
    const mine = await b.send(
      'PATCH',
      `/v1/orgs/${org.id}/roles/${id}`,
      { permissions: ['org.read', 'role.manage', 'member.update'] },
      { 'if-match': '"1"' },
    );
    expect(mine.status).toBe(403);
    // Project permissions reach every project the role is used in, so they need the matching organization right.
    expect((await createRole(b, ['project.delete'], 'project')).status).toBe(403);
    expect((await createRole(people.admin.b, ['project.read', 'project.delete'], 'project')).status).toBe(
      201,
    );
  });

  test('a demoted admin cannot use the cached minute to climb back', async () => {
    const demoted = await addMember(app, org, 'admin');
    expect((await demoted.b.get(`/v1/orgs/${org.id}/me`)).status).toBe(200); // fills the cache
    // Straight in the database, so nothing clears the cache.
    await admin.query(
      'UPDATE core.organization_members SET role_id = $1 WHERE org_id = $2 AND user_id = $3',
      [org.roles.viewer, org.id, demoted.userId],
    );
    expect((await demoted.b.get(`/v1/orgs/${org.id}/me`)).body.role.name).toBe('Admin');
    expect((await assign(demoted.b, demoted.userId, org.roles.admin)).status).toBe(403);
  });

  test('two owners demoting each other at the same moment leave one', async () => {
    const duel = await createOrgWithRoles();
    const [x, y] = await Promise.all([addMember(app, duel, 'owner'), addMember(app, duel, 'owner')]);
    const answers = await Promise.all([
      assign(x.b, y.userId, duel.roles.member, duel),
      assign(y.b, x.userId, duel.roles.member, duel),
    ]);
    expect(answers.map((answer) => answer.status).sort()).toEqual([200, 403]);
    const last = answers[0].status === 200 ? x : y;
    expect((await assign(last.b, last.userId, duel.roles.admin, duel)).body).toMatchObject({
      code: 'rule_violated',
    });
  });
});

describe('roles', () => {
  test('a change works at once, although permissions are cached', async () => {
    const { b, userId } = await addMember(app, org, 'viewer');
    const permissions = async () => (await b.get(`/v1/orgs/${org.id}/me`)).body.permissions as string[];
    const role = (await createRole(people.owner.b, ['org.read', 'audit.read'])).body as {
      id: string;
      version: number;
    };
    expect(await permissions()).not.toContain('audit.read');
    expect((await assign(people.owner.b, userId, role.id)).status).toBe(200);
    expect(await permissions()).toEqual(['audit.read', 'org.read']);
    await people.owner.b.send(
      'PATCH',
      `/v1/orgs/${org.id}/roles/${role.id}`,
      { permissions: ['org.read'] },
      { 'if-match': `"${role.version}"` },
    );
    expect(await permissions()).toEqual(['org.read']);
  });

  test('two people editing: the second is told, not overwritten', async () => {
    const role = (await createRole(people.owner.b, ['org.read'])).body as { id: string; version: number };
    const edit = (name: string, headers: Record<string, string> = { 'if-match': `"${role.version}"` }) =>
      people.owner.b.send('PATCH', `/v1/orgs/${org.id}/roles/${role.id}`, { name }, headers);
    expect((await edit(`A ${role.id}`)).status).toBe(200);
    expect((await edit('B')).status).toBe(412);
    expect((await edit('B', {})).status).toBe(428);
  });

  test('built-in, duplicate, mixed and used roles are protected', async () => {
    const { b } = people.owner;
    const path = `/v1/orgs/${org.id}/roles`;
    expect((await b.send('DELETE', `${path}/${org.roles.viewer}`)).body.code).toBe('rule_violated');
    expect(
      (await b.send('PATCH', `${path}/${org.roles.viewer}`, { permissions: [] }, { 'if-match': '"1"' })).body
        .code,
    ).toBe('rule_violated');
    expect((await b.post(path, { scope: 'org', name: 'OWNER', permissions: [] })).status).toBe(409);
    expect((await createRole(b, ['org.read', 'task.create'])).body.errors).toMatchObject([
      { path: 'permissions' },
    ]);
    const { id } = (await createRole(b, ['org.read'])).body as { id: string };
    const change = await b.send(
      'PATCH',
      `${path}/${id}`,
      { permissions: ['task.create'] },
      { 'if-match': '"1"' },
    );
    expect(change.body.errors).toMatchObject([{ path: 'permissions' }]);
    const holder = await addMember(app, org, { id });
    expect((await b.send('DELETE', `${path}/${id}`)).status).toBe(409);
    await assign(b, holder.userId, org.roles.viewer);
    expect((await b.send('DELETE', `${path}/${id}`)).status).toBe(200);
    // A project role cannot be given to a member of the organization.
    expect((await assign(b, holder.userId, org.roles.project_manager)).body.code).toBe('invalid_reference');
  });

  test('changes are in the audit log and announced, and refused ones are not', async () => {
    const { userId } = await addMember(app, org, 'viewer');
    await assign(people.admin.b, userId, org.roles.owner);
    await assign(people.admin.b, userId, org.roles.member);
    const { rows } = await admin.query(
      'SELECT actor_user_id, action, metadata FROM core.audit_logs WHERE target_id = $1',
      [userId],
    );
    expect(rows).toEqual([
      {
        actor_user_id: people.admin.userId,
        action: 'member.role_changed',
        metadata: { from: org.roles.viewer, to: org.roles.member },
      },
    ]);
    expect(await count('core.outbox_events WHERE aggregate_id = $1', [userId])).toBe(1);
  });
});

test('an organization can require two-step sign-in', async () => {
  const strict = await createOrgWithRoles();
  await admin.query('UPDATE core.organizations SET require_mfa = true WHERE id = $1', [strict.id]);
  const { b, userId } = await addMember(app, strict, 'owner');
  expect((await b.get(`/v1/orgs/${strict.id}/me`)).body).toMatchObject({ code: 'mfa_required' });
  expect((await b.get('/v1/me')).status).toBe(200); // or they could not turn it on
  const verified = await addMember(app, strict, 'owner');
  await admin.query('UPDATE identity.sessions SET mfa_verified_at = now() WHERE user_id = $1', [
    verified.userId,
  ]);
  expect((await verified.b.get(`/v1/orgs/${strict.id}/me`)).status).toBe(200);
  expect(userId).not.toBe(verified.userId);
});

test('without the cache, permissions still come from the database', async () => {
  const degraded = await startApi({ REDIS_CACHE_URL: 'redis://127.0.0.1:1' });
  const { b, userId } = await addMember(degraded, org, 'viewer');
  expect((await createRole(b, [])).status).toBe(403);
  const owner = new Browser(degraded);
  owner.token = people.owner.b.token;
  expect((await assign(owner, userId, org.roles.admin)).status).toBe(200);
  expect((await createRole(b, [])).status).toBe(201);
});

describe('inside a project', () => {
  const db = openCoreDb();
  const project = async (visibility: 'org' | 'private'): Promise<string> => {
    const { rows } = await admin.query<{ id: string }>(
      `INSERT INTO core.projects (org_id, key, name, visibility, created_by) VALUES ($1, $2, 'P', $3, $4) RETURNING id`,
      [org.id, `P${randomUUID().slice(0, 6).toUpperCase()}`, visibility, people.owner.userId],
    );
    return rows[0]?.id ?? '';
  };
  const permissions = async (role: OrgRole, projectId: string, userId = people[role].userId, inOrg = org) => {
    const { rows } = await admin.query<{ permission_key: Permission }>(
      'SELECT permission_key FROM core.role_permissions WHERE role_id = $1',
      [inOrg.roles[role]],
    );
    const access: OrgAccess = {
      orgId: inOrg.id,
      userId,
      roleId: inOrg.roles[role],
      roleName: role,
      permissions: new Set(rows.map((row) => row.permission_key)),
      requiresMfa: false,
    };
    return [...(await db.tenant(access, (tx) => readProjectPermissions(tx, access, projectId)))].sort();
  };
  const everything = [...projectPermissions].sort();
  const developer = [
    'attachment.create',
    'comment.create',
    'project.read',
    'report.read',
    'task.assign',
    'task.create',
    'task.update',
  ];
  const join = (projectId: string, userId: string, role: BuiltInRole) =>
    admin.query(
      'INSERT INTO core.project_members (org_id, project_id, user_id, role_id) VALUES ($1, $2, $3, $4)',
      [org.id, projectId, userId, org.roles[role]],
    );

  test('open projects can be read by all, private ones only by their members and admins', async () => {
    const [open, closed] = [await project('org'), await project('private')];
    expect(await permissions('viewer', open)).toEqual(['project.read']);
    expect(await permissions('member', closed)).toEqual([]);
    expect(await permissions('admin', closed)).toEqual(everything);
    await join(closed, people.member.userId, 'developer');
    expect(await permissions('member', closed)).toEqual(developer);
  });

  test('a team gives its role, added to your own', async () => {
    const id = await project('private');
    const { userId } = await addMember(app, org, 'member');
    const team = await admin.query<{ id: string }>(
      'INSERT INTO core.teams (org_id, name) VALUES ($1, $2) RETURNING id',
      [org.id, randomUUID()],
    );
    const teamId = team.rows[0]?.id;
    await admin.query('INSERT INTO core.team_members (org_id, team_id, user_id) VALUES ($1, $2, $3)', [
      org.id,
      teamId,
      userId,
    ]);
    await admin.query(
      'INSERT INTO core.project_teams (org_id, project_id, team_id, role_id) VALUES ($1, $2, $3, $4)',
      [org.id, id, teamId, org.roles.project_viewer],
    );
    expect(await permissions('member', id, userId)).toEqual(['project.read', 'report.read']);
    await join(id, userId, 'developer');
    expect(await permissions('member', id, userId)).toEqual(developer);
  });

  test('nothing for a deleted project or one of another organization', async () => {
    const id = await project('org');
    expect(await permissions('owner', id, stranger.userId, other)).toEqual([]);
    await admin.query('UPDATE core.projects SET deleted_at = now() WHERE id = $1', [id]);
    expect(await permissions('owner', id)).toEqual([]);
  });
});
