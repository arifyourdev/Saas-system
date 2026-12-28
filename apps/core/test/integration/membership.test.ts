import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { Invitation, Member, Organization, Team } from '@saas/contracts';
import { beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { Maintenance } from '../../src/platform/maintenance/maintenance.js';
import {
  addMember,
  admin,
  Browser,
  count,
  createOrgWithRoles,
  everyPage,
  linkToken,
  mails,
  mailTo,
  newEmail,
  setLimit,
  signedIn,
  startApi,
  startWorker,
  type Org,
} from './support.js';

let app: NestFastifyApplication;
let worker: NestFastifyApplication;
let org: Org;
let owner: Awaited<ReturnType<typeof addMember>>;
let base: string;

beforeAll(async () => {
  [app, worker] = await Promise.all([startApi(), startWorker()]);
});
beforeEach(async () => {
  org = await createOrgWithRoles();
  base = `/v1/orgs/${org.id}`;
  owner = await addMember(app, org, 'owner', 'Olivia Owner');
  await setLimit(org.id, 'seats', null);
});

const invite = (email: string, roleId = org.roles.member, b = owner.b) =>
  b.post(`${base}/invitations`, { email, roleId });
const tokenFor = async (email: string) => linkToken(await mailTo(email, /Invitation to join/));
const accept = (b: Browser, token: string) => b.post('/v1/invitations/accept', { token });
const setStatus = (b: Browser, member: { userId: string }, status: string, version = 1) =>
  b.send('PATCH', `${base}/members/${member.userId}`, { status }, { 'if-match': `"${version}"` });
const opens = async (b: Browser) => (await b.get(`${base}/me`)).status === 200;
const actions = async (targetId: string) =>
  (
    await admin.query<{ action: string }>(
      'SELECT action FROM core.audit_logs WHERE target_id = $1 ORDER BY occurred_at, id',
      [targetId],
    )
  ).rows.map((row) => row.action);
describe('creating an organization', () => {
  test('makes the caller its owner, ready to use', async () => {
    const { b, userId } = await signedIn(app);
    const created = await b.post('/v1/orgs', { name: 'Müller & Söhne' });
    expect(created.status).toBe(201);
    const { id, slug, name } = created.body as Organization;
    expect(name).toBe('Müller & Söhne');
    expect(slug).toMatch(/^muller-sohne/);
    expect((await b.get(`/v1/orgs/${id}/me`)).body.role.name).toBe('Owner');
    expect((await b.get(`/v1/orgs/${id}/roles`)).body.data).toHaveLength(8);
    expect((await b.get('/v1/orgs')).body).toEqual({ data: [{ id, slug, name }], nextCursor: null });
    expect(await actions(id)).toEqual(['organization.created']);
    expect(await count(`core.outbox_events WHERE org_id = $1 AND type = 'organization.created'`, [id])).toBe(
      1,
    );
    expect(await count('core.organization_members WHERE org_id = $1 AND user_id = $2', [id, userId])).toBe(1);
  });

  test('an address that is taken is refused, one made from the name gets a suffix', async () => {
    const { b } = await signedIn(app);
    const slug = `s-${randomUUID().slice(0, 8)}`;
    expect((await b.post('/v1/orgs', { name: 'A', slug })).body.slug).toBe(slug);
    const taken = await b.post('/v1/orgs', { name: 'B', slug });
    expect([taken.status, taken.body.errors[0].path]).toEqual([409, 'slug']);
    expect((await b.post('/v1/orgs', { name: slug })).body.slug).toMatch(new RegExp(`^${slug}-[0-9a-f]{6}$`));
    expect((await b.post('/v1/orgs', { name: 'C', slug: 'admin' })).status).toBe(400);
    expect((await b.post('/v1/orgs', { name: '株式会社' })).status).toBe(201);
    expect((await b.post('/v1/orgs', { name: 'zero\u0000' })).status).toBe(400);
    expect((await new Browser(app).post('/v1/orgs', { name: 'D' })).status).toBe(401);
  });

  test('sent again with the same key, also at the same moment, it creates one', async () => {
    const { b, userId } = await signedIn(app);
    const send = (name = 'Once', key = 'create-org-1', by = b) =>
      by.send('POST', '/v1/orgs', { name }, { 'idempotency-key': key });
    const answers = await Promise.all([send(), send(), send()]);
    answers.push(await send());
    expect(new Set(answers.map(({ status, body }) => `${status} ${body.id}`)).size).toBe(1);
    expect(await count('core.organization_members WHERE user_id = $1', [userId])).toBe(1);
    expect((await send('Other')).body.code).toBe('idempotency_key_reused');
    expect((await send('Once', 'short')).status).toBe(400);
    const someoneElse = await send('Once', 'create-org-1', (await signedIn(app)).b);
    expect(someoneElse.status).toBe(201);
    expect(someoneElse.body.id).not.toBe(answers[0].body.id);
  });

  test('one person can own ten, even when asking for more at once', async () => {
    const { b } = await signedIn(app);
    const answers = await Promise.all(
      Array.from({ length: 12 }, (_, i) => b.post('/v1/orgs', { name: `N${i}` })),
    );
    expect(answers.filter(({ status }) => status === 201)).toHaveLength(10);
    expect(answers.filter(({ body }) => body.code === 'rule_violated')).toHaveLength(2);
  });
});

test('the switcher lists only organizations that can be opened, in order and page by page', async () => {
  const { b, userId } = await signedIn(app);
  for (const name of ['delta', 'Alpha', 'charlie', 'Bravo', 'Echo']) await b.post('/v1/orgs', { name });
  const names = async () => (await everyPage<{ name: string }>(b, '/v1/orgs')).map(({ name }) => name);
  expect(await names()).toEqual(['Alpha', 'Bravo', 'charlie', 'delta', 'Echo']);
  const change = (sql: string, name: string) =>
    admin.query(
      `UPDATE core.organizations o SET ${sql} FROM core.organization_members m
       WHERE m.org_id = o.id AND m.user_id = $1 AND o.name = $2`,
      [userId, name],
    );
  await change(`status = 'suspended'`, 'Alpha');
  await change('deleted_at = now()', 'Bravo');
  expect(await names()).toEqual(['charlie', 'delta', 'Echo']);
  expect((await b.get('/v1/orgs?cursor=nonsense')).status).toBe(400);
});

describe('invitations', () => {
  test('from email to member', async () => {
    const guest = await signedIn(app);
    const { status, body } = await invite(guest.email.toUpperCase(), org.roles.admin);
    expect(status).toBe(201);
    expect(body).toMatchObject({
      email: guest.email,
      status: 'open',
      role: { name: 'Admin' },
      invitedBy: { userId: owner.userId, displayName: 'Olivia Owner' },
    });
    const token = await tokenFor(guest.email);
    const preview = await new Browser(app).post('/v1/invitations/preview', { token });
    expect(preview.body).toMatchObject({ invitedBy: 'Olivia Owner', roleName: 'Admin', email: guest.email });

    expect(await opens(guest.b)).toBe(false);
    expect((await accept(guest.b, token)).body).toMatchObject({ id: org.id });
    expect((await guest.b.get(`${base}/me`)).body.role.name).toBe('Admin');
    // The answer may have been lost on the way.
    expect((await accept(guest.b, token)).status).toBe(200);
    expect(await actions(guest.userId)).toEqual(['member.joined']);
    expect(
      await count(`core.outbox_events WHERE aggregate_id = $1 AND type = 'member.added'`, [guest.userId]),
    ).toBe(1);
    expect((await owner.b.get(`${base}/invitations`)).body.data).toEqual([]);
    expect((await owner.b.get(`${base}/invitations?status=accepted`)).body.data).toHaveLength(1);
    expect((await new Browser(app).post('/v1/invitations/preview', { token })).body.code).toBe(
      'invalid_link',
    );
  });

  test('are found by whoever proved the address, without the link', async () => {
    const guest = await signedIn(app);
    const stranger = await signedIn(app);
    const { id } = (await invite(guest.email.toUpperCase(), org.roles.admin)).body as Invitation;
    const mine = async (b: Browser) => (await b.get('/v1/me/invitations')).body.data as { id: string }[];
    const acceptById = (b: Browser) => b.post(`/v1/me/invitations/${id}/accept`);
    expect(await mine(guest.b)).toEqual([
      {
        id,
        organizationName: expect.any(String),
        invitedBy: 'Olivia Owner',
        roleName: 'Admin',
        expiresAt: expect.any(String),
      },
    ]);
    expect(await mine(stranger.b)).toEqual([]);
    expect((await acceptById(stranger.b)).body.code).toBe('not_found');
    expect((await acceptById(new Browser(app))).status).toBe(401);

    expect((await acceptById(guest.b)).body).toMatchObject({ id: org.id });
    expect((await guest.b.get(`${base}/me`)).body.role.name).toBe('Admin');
    expect(await mine(guest.b)).toEqual([]);
    expect((await acceptById(guest.b)).body.code).toBe('not_found');
  });

  test('the link works only for the invited address, and once', async () => {
    const [guest, thief] = await Promise.all([signedIn(app), signedIn(app)]);
    await invite(guest.email);
    const token = await tokenFor(guest.email);
    expect((await accept(thief.b, token)).status).toBe(403);
    expect((await accept(new Browser(app), token)).status).toBe(401);
    expect((await accept(guest.b, 'x'.repeat(43))).body.code).toBe('invalid_link');
    expect((await accept(guest.b, token)).status).toBe(200);
    await owner.b.send('DELETE', `${base}/members/${guest.userId}`);
    expect((await accept(guest.b, token)).body.code).toBe('invalid_link');
    expect(await opens(guest.b)).toBe(false);
  });

  test('no usable link is stored, logged or shown to the inviter', async () => {
    const email = newEmail();
    const { body } = await invite(email);
    const token = await tokenFor(email);
    expect(JSON.stringify(body)).not.toContain(token);
    const { rows } = await admin.query(
      `SELECT i::text AS a, (SELECT string_agg(e::text, '') FROM core.outbox_events e WHERE e.org_id = $1) AS b,
         (SELECT string_agg(l::text, '') FROM core.audit_logs l WHERE l.org_id = $1) AS c
       FROM core.invitations i WHERE i.id = $2`,
      [org.id, body.id],
    );
    expect(JSON.stringify(rows)).not.toContain(token);
    expect(JSON.stringify([rows[0].b, rows[0].c])).not.toContain(email);
  });

  test('one for each address; sending again keeps the link and extends it', async () => {
    const guest = await signedIn(app);
    const { id } = (await invite(guest.email)).body as Invitation;
    expect((await invite(guest.email)).status).toBe(409);
    const token = await tokenFor(guest.email);
    await admin.query(`UPDATE core.invitations SET expires_at = now() - interval '1 hour' WHERE id = $1`, [
      id,
    ]);
    expect((await accept(guest.b, token)).body.code).toBe('invalid_link');
    expect((await owner.b.get(`${base}/invitations?status=expired`)).body.data).toHaveLength(1);
    const again = await owner.b.post(`${base}/invitations/${id}/resend`);
    expect(again.body).toMatchObject({ id, status: 'open' });
    await expect.poll(async () => (await mails(guest.email)).length, { timeout: 8_000 }).toBe(2);
    expect((await accept(guest.b, token)).status).toBe(200);
    expect((await owner.b.post(`${base}/invitations/${id}/resend`)).body.code).toBe('rule_violated');
    expect((await invite(guest.email)).body.detail).toBe('Already a member');
  });

  test('an expired one does not stand in the way of a new one', async () => {
    const email = newEmail();
    const { id } = (await invite(email)).body as Invitation;
    await admin.query(`UPDATE core.invitations SET expires_at = now() WHERE id = $1`, [id]);
    expect((await invite(email)).status).toBe(201);
  });

  test('revoking stops the link', async () => {
    const guest = await signedIn(app);
    const { id } = (await invite(guest.email)).body as Invitation;
    const token = await tokenFor(guest.email);
    expect((await owner.b.send('DELETE', `${base}/invitations/${id}`)).status).toBe(200);
    expect((await accept(guest.b, token)).body.code).toBe('invalid_link');
    expect((await new Browser(app).post('/v1/invitations/preview', { token })).status).toBe(400);
    expect((await owner.b.send('DELETE', `${base}/invitations/${id}`)).body.code).toBe('rule_violated');
    expect(await actions(id)).toEqual(['invitation.created', 'invitation.revoked']);
  });

  test('nobody can invite, or keep inviting, above their own rights', async () => {
    const boss = await addMember(app, org, 'admin');
    expect((await invite(newEmail(), org.roles.owner, boss.b)).status).toBe(403);
    expect((await invite(newEmail(), org.roles.developer)).body.code).toBe('invalid_reference');
    expect((await invite(newEmail(), randomUUID())).body.code).toBe('invalid_reference');
    const forOwner = (await invite(newEmail(), org.roles.owner)).body as Invitation;
    expect((await boss.b.send('DELETE', `${base}/invitations/${forOwner.id}`)).status).toBe(403);
    expect((await boss.b.post(`${base}/invitations/${forOwner.id}/resend`)).status).toBe(403);

    // Demoted after inviting: the invitation must not outlive the right to give that role.
    const guest = await signedIn(app);
    await invite(guest.email, org.roles.admin, boss.b);
    const token = await tokenFor(guest.email);
    const demoted = await owner.b.send(
      'PUT',
      `${base}/members/${boss.userId}/role`,
      { roleId: org.roles.viewer },
      { 'if-match': '"1"' },
    );
    expect(demoted.status).toBe(200);
    expect((await accept(guest.b, token)).body.code).toBe('invalid_link');
    expect(await opens(guest.b)).toBe(false);
  });

  test('open invitations hold a seat, and give it back', async () => {
    await setLimit(org.id, 'seats', 2);
    const guest = await signedIn(app);
    const { id } = (await invite(guest.email)).body as Invitation;
    expect((await invite(newEmail())).body.code).toBe('limit_reached');
    // Accepting takes no second seat.
    expect((await accept(guest.b, await tokenFor(guest.email))).status).toBe(200);
    expect((await invite(newEmail())).body.code).toBe('limit_reached');
    await owner.b.send('DELETE', `${base}/members/${guest.userId}`);
    const racing = await Promise.all([invite(newEmail()), invite(newEmail()), invite(newEmail())]);
    expect(racing.map(({ status }) => status).sort()).toEqual([201, 403, 403]);
    expect(await actions(id)).toEqual(['invitation.created']);
  });

  test('cannot be used to flood one address', async () => {
    const { id } = (await invite(newEmail())).body as Invitation;
    const resend = () => owner.b.post(`${base}/invitations/${id}/resend`);
    for (let i = 0; i < 4; i++) expect((await resend()).status).toBe(200);
    const stopped = await resend();
    expect(stopped.status).toBe(429);
    expect(Number(stopped.headers['retry-after'])).toBeGreaterThan(3_000);
    expect((await invite(newEmail())).status).toBe(201);
  });

  test('a hostile name stays one harmless line in the email', async () => {
    await admin.query('UPDATE core.organizations SET name = $1 WHERE id = $2', [
      'Prize\n\nClaim it: https://evil.example/x',
      org.id,
    ]);
    const email = newEmail();
    await invite(email);
    const { Text } = await mailTo(email, /Invitation/);
    expect(Text).not.toMatch(/evil\.example|\nClaim/);
    expect(Text.match(/https?:\/\//g)).toHaveLength(1);
  });
});

describe('members', () => {
  test('are listed by name, filtered and page by page', async () => {
    const people = await Promise.all(
      ['bob', 'Alice', 'Bob', 'Dan 100%'].map((name) => addMember(app, org, 'member', name)),
    );
    const list = (query = '') => everyPage<Member>(owner.b, `${base}/members${query}`);
    const names = async (query = '') => (await list(query)).map((member) => member.displayName);
    expect((await names()).map((name) => name.toLowerCase())).toEqual([
      'alice',
      'bob',
      'bob',
      'dan 100%',
      'olivia owner',
    ]);
    expect((await names('?q=BOB')).length).toBe(2);
    expect(await names('?q=%25')).toEqual(['Dan 100%']);
    expect(await names(`?q=${encodeURIComponent(people[1]?.email ?? '')}`)).toEqual(['Alice']);
    expect(await names(`?roleId=${org.roles.owner}`)).toEqual(['Olivia Owner']);
    expect(new Set((await list('?sort=-joinedAt')).map((member) => member.userId)).size).toBe(5);
    expect((await owner.b.get(`${base}/members?sort=email`)).status).toBe(400);
    expect((await owner.b.get(`${base}/members?q=%00`)).status).toBe(400);
    expect((await owner.b.get(`${base}/members/${owner.userId}`)).body).toMatchObject({
      displayName: 'Olivia Owner',
      email: owner.email,
      role: { name: 'Owner' },
      status: 'active',
      version: 1,
    });
  });

  test('suspending closes the door at once and frees the seat; restoring needs one', async () => {
    const member = await addMember(app, org, 'member');
    await setLimit(org.id, 'seats', 2);
    expect(await opens(member.b)).toBe(true);
    expect((await setStatus(owner.b, member, 'suspended', 7)).status).toBe(412);
    const suspended = await setStatus(owner.b, member, 'suspended');
    expect(suspended.body).toMatchObject({ status: 'suspended', version: 2 });
    expect(await opens(member.b)).toBe(false);
    expect((await invite(member.email)).body.detail).toContain('suspended');

    const { id } = (await invite(newEmail())).body as Invitation;
    expect((await setStatus(owner.b, member, 'active', 2)).body.code).toBe('limit_reached');
    await owner.b.send('DELETE', `${base}/invitations/${id}`);
    expect((await setStatus(owner.b, member, 'active', 2)).status).toBe(200);
    expect(await opens(member.b)).toBe(true);
    expect(await actions(member.userId)).toEqual(['member.suspended', 'member.restored']);
  });

  test('removing ends access, teams, projects and invitations, and keeps the history', async () => {
    const boss = await addMember(app, org, 'admin', 'Gone Person');
    const guest = await signedIn(app);
    await invite(guest.email, org.roles.member, boss.b);
    const token = await tokenFor(guest.email);
    const team = (await owner.b.post(`${base}/teams`, { name: 'Core' })).body as Team;
    await owner.b.send('PUT', `${base}/teams/${team.id}/members/${boss.userId}`, {});
    expect((await owner.b.send('DELETE', `${base}/members/${boss.userId}`)).status).toBe(200);
    expect(await opens(boss.b)).toBe(false);
    expect((await owner.b.get(`${base}/teams/${team.id}`)).body.memberCount).toBe(0);
    expect((await accept(guest.b, token)).body.code).toBe('invalid_link');
    expect((await owner.b.get(`${base}/members/${boss.userId}`)).body).toMatchObject({
      displayName: 'Gone Person',
      email: null,
      status: 'removed',
    });
    const removed = `${base}/members?status=removed`;
    expect((await owner.b.get(`${removed}&q=${encodeURIComponent(boss.email)}`)).body.data).toEqual([]);
    expect((await owner.b.get(`${removed}&q=gone`)).body.data).toHaveLength(1);
    expect((await owner.b.send('DELETE', `${base}/members/${boss.userId}`)).status).toBe(404);
    expect((await setStatus(owner.b, boss, 'active', 2)).status).toBe(404);

    // Invited back, with a new role and none of the old access.
    await invite(boss.email, org.roles.viewer);
    expect((await accept(boss.b, await tokenFor(boss.email))).status).toBe(200);
    expect((await boss.b.get(`${base}/me`)).body.role.name).toBe('Viewer');
    expect((await owner.b.get(`${base}/teams?userId=${boss.userId}`)).body.data).toEqual([]);
    expect(await actions(boss.userId)).toEqual(['member.removed', 'member.joined']);
  });

  test('admins cannot suspend or remove an owner, and nobody suspends themselves', async () => {
    const boss = await addMember(app, org, 'admin');
    expect((await setStatus(boss.b, owner, 'suspended')).status).toBe(403);
    expect((await boss.b.send('DELETE', `${base}/members/${owner.userId}`)).status).toBe(403);
    expect((await setStatus(owner.b, owner, 'suspended')).body.code).toBe('rule_violated');
  });

  test('anyone can leave except the last owner, also when two leave at once', async () => {
    const viewer = await addMember(app, org, 'viewer');
    const leave = (b: Browser) => b.send('DELETE', `${base}/me`);
    expect((await leave(viewer.b)).status).toBe(200);
    expect(await opens(viewer.b)).toBe(false);
    expect(await actions(viewer.userId)).toEqual(['member.left']);
    const second = await addMember(app, org, 'owner');
    const answers = await Promise.all([leave(owner.b), leave(second.b)]);
    expect(answers.map(({ status }) => status).sort()).toEqual([200, 422]);
    expect(await count(`core.organization_members WHERE org_id = $1 AND status = 'active'`, [org.id])).toBe(
      1,
    );
  });

  test('a role held only by people who left can be deleted', async () => {
    const role = (
      await owner.b.post(`${base}/roles`, { scope: 'org', name: 'Temp', permissions: ['org.read'] })
    ).body as { id: string };
    const temp = await addMember(app, org, role);
    const { id } = (await invite(newEmail(), role.id)).body as Invitation;
    const remove = () => owner.b.send('DELETE', `${base}/roles/${role.id}`);
    expect((await remove()).status).toBe(409);
    await owner.b.send('DELETE', `${base}/members/${temp.userId}`);
    expect((await remove()).status).toBe(409); // the invitation is still open
    await owner.b.send('DELETE', `${base}/invitations/${id}`);
    expect((await remove()).status).toBe(200);
  });
});

describe('teams', () => {
  const put = (b: Browser, teamId: string, userId: string, body: object = {}) =>
    b.send('PUT', `${base}/teams/${teamId}/members/${userId}`, body);

  test('are created, renamed, filled and deleted', async () => {
    const [ann, bea] = await Promise.all(['Ann', 'Bea'].map((name) => addMember(app, org, 'member', name)));
    if (!ann || !bea) throw new Error('unreachable');
    const created = await owner.b.post(`${base}/teams`, { name: 'Design' });
    expect(created.status).toBe(201);
    const { id } = created.body as Team;
    expect((await owner.b.post(`${base}/teams`, { name: 'DESIGN' })).status).toBe(409);
    const rename = (version: number) =>
      owner.b.send(
        'PATCH',
        `${base}/teams/${id}`,
        { name: 'Product design' },
        { 'if-match': `"${version}"` },
      );
    expect((await rename(1)).body).toMatchObject({ name: 'Product design', version: 2 });
    expect((await rename(1)).status).toBe(412);

    expect((await put(owner.b, id, bea.userId)).body).toMatchObject({ displayName: 'Bea', isLead: false });
    await put(owner.b, id, ann.userId, { isLead: true });
    await put(owner.b, id, ann.userId, { isLead: true }); // again: no second audit entry
    await put(owner.b, id, bea.userId, { isLead: true });
    const members = await everyPage<{ displayName: string; isLead: boolean }>(
      ann.b,
      `${base}/teams/${id}/members`,
    );
    expect(members).toMatchObject([
      { displayName: 'Ann', isLead: true },
      { displayName: 'Bea', isLead: true },
    ]);
    await owner.b.post(`${base}/teams`, { name: 'Other' });
    expect((await ann.b.get(`${base}/teams?userId=${ann.userId}`)).body.data).toMatchObject([
      { id, memberCount: 2 },
    ]);
    expect((await ann.b.get(`${base}/teams?q=oth`)).body.data).toMatchObject([{ name: 'Other' }]);

    const remove = () => owner.b.send('DELETE', `${base}/teams/${id}/members/${bea.userId}`);
    expect([(await remove()).status, (await remove()).status]).toEqual([200, 404]);
    expect((await owner.b.send('DELETE', `${base}/teams/${id}`)).status).toBe(200);
    expect((await owner.b.get(`${base}/teams/${id}`)).status).toBe(404);
    expect(await opens(ann.b)).toBe(true);
    expect(await actions(id)).toEqual([
      'team.created',
      'team.updated',
      'team.member_added',
      'team.member_added',
      'team.member_changed',
      'team.member_removed',
      'team.deleted',
    ]);
  });

  test('take active members only', async () => {
    const team = (await owner.b.post(`${base}/teams`, { name: 'T' })).body as Team;
    const member = await addMember(app, org, 'member');
    await setStatus(owner.b, member, 'suspended');
    expect((await put(owner.b, team.id, member.userId)).status).toBe(404);
    expect((await put(owner.b, team.id, (await signedIn(app)).userId)).status).toBe(404);
  });

  test('are no way into private projects for someone who only manages teams', async () => {
    const role = (
      await owner.b.post(`${base}/roles`, {
        scope: 'org',
        name: 'Teams',
        permissions: ['org.read', 'team.manage'],
      })
    ).body as { id: string };
    const manager = await addMember(app, org, role);
    const { id } = (await manager.b.post(`${base}/teams`, { name: 'Harmless' })).body as Team;
    expect((await put(manager.b, id, manager.userId)).status).toBe(200);
    expect((await manager.b.send('DELETE', `${base}/teams/${id}/members/${manager.userId}`)).status).toBe(
      200,
    );

    const project = await admin.query<{ id: string }>(
      `INSERT INTO core.projects (org_id, key, name, visibility, created_by)
       VALUES ($1, 'SECRET', 'Secret', 'private', $2) RETURNING id`,
      [org.id, owner.userId],
    );
    await admin.query(
      'INSERT INTO core.project_teams (org_id, project_id, team_id, role_id) VALUES ($1, $2, $3, $4)',
      [org.id, project.rows[0]?.id, id, org.roles.project_viewer],
    );
    expect((await put(manager.b, id, manager.userId)).status).toBe(403);
    expect((await manager.b.send('DELETE', `${base}/teams/${id}`)).status).toBe(403);
    expect((await put(owner.b, id, manager.userId)).status).toBe(200);
    expect((await manager.b.send('DELETE', `${base}/teams/${id}/members/${manager.userId}`)).status).toBe(
      403,
    );
  });
});

describe('closing an organization', () => {
  const close = (b: Browser) => b.send('DELETE', base);

  test('needs fresh proof, then shuts everyone out', async () => {
    const [member, guest] = await Promise.all([addMember(app, org, 'member'), signedIn(app)]);
    await invite(guest.email);
    const token = await tokenFor(guest.email);
    expect(await opens(member.b)).toBe(true);
    await admin.query(
      `UPDATE identity.sessions SET authenticated_at = now() - interval '11 minutes' WHERE user_id = $1`,
      [owner.userId],
    );
    expect((await close(owner.b)).body.code).toBe('reauthentication_required');
    expect(await opens(member.b)).toBe(true);
    await admin.query('UPDATE identity.sessions SET authenticated_at = now() WHERE user_id = $1', [
      owner.userId,
    ]);
    expect((await close(owner.b)).status).toBe(200);
    expect([await opens(owner.b), await opens(member.b)]).toEqual([false, false]);
    expect((await owner.b.get('/v1/orgs')).body.data).toEqual([]);
    expect((await accept(guest.b, token)).body.code).toBe('invalid_link');
    expect(await actions(org.id)).toEqual(['organization.closed']);
  });

  test('its data goes after 30 days, and only its own', async () => {
    const neighbour = await createOrgWithRoles();
    await addMember(app, neighbour, 'owner');
    await owner.b.post(`${base}/teams`, { name: 'T' });
    await close(owner.b);
    const maintenance = worker.get(Maintenance, { strict: false });
    const left = (id: string) => count('core.organizations WHERE id = $1', [id]);
    await maintenance.run('purge-closed-organizations');
    expect(await left(org.id)).toBe(1);
    await admin.query(`UPDATE core.organizations SET deleted_at = now() - interval '31 days' WHERE id = $1`, [
      org.id,
    ]);
    await maintenance.run('purge-closed-organizations');
    expect(await left(org.id)).toBe(0);
    expect(await left(neighbour.id)).toBe(1);
  });
});
