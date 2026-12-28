import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { Organization } from '@saas/contracts';
import { beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { Entitlements } from '../../src/modules/entitlements/index.js';
import { requestClaim } from '../../src/platform/database/request-claim.js';
import { connectRedis } from '../../src/platform/queue/redis.js';
import {
  addMember,
  admin,
  Browser,
  count,
  createOrgWithRoles,
  logger,
  openCoreDb,
  setLimit,
  startApi,
  urls,
  type Org,
} from './support.js';

let app: NestFastifyApplication;
let org: Org;
let owner: { b: Browser; userId: string };
const db = openCoreDb(10);

beforeAll(async () => {
  app = await startApi();
});
beforeEach(async () => {
  org = await createOrgWithRoles();
  owner = await addMember(app, org, 'owner');
});

describe('settings', () => {
  const read = async (b = owner.b) =>
    (await b.get(`/v1/orgs/${org.id}`)).body as Organization & { code?: string };
  const patch = (path: string, body: object, version: number, b = owner.b) =>
    b.send('PATCH', `/v1/orgs/${org.id}${path}`, body, { 'if-match': `"${version}"` });

  test('start with defaults and change one at a time', async () => {
    const before = await read();
    expect(before).toMatchObject({
      preferences: { timezone: 'UTC', weekStartsOn: 'monday' },
      security: { requireMfa: false },
      ai: { enabled: true },
    });
    const saved = await patch(
      '',
      { name: 'Acme', preferences: { timezone: 'Asia/Karachi' } },
      before.version,
    );
    expect(saved.status).toBe(200);
    expect(saved.body).toMatchObject({
      name: 'Acme',
      preferences: { timezone: 'Asia/Karachi', weekStartsOn: 'monday' },
    });
    expect((await patch('', { name: 'Other' }, before.version)).status).toBe(412);
    expect((await patch('/ai', { enabled: false }, (saved.body as Organization).version)).body.ai).toEqual({
      enabled: false,
      memberCreditsPerMonth: null,
    });
    expect(await read()).toMatchObject({ name: 'Acme', ai: { enabled: false } });

    const { rows } = await admin.query<{ metadata: object }>(
      'SELECT metadata FROM core.audit_logs WHERE org_id = $1 ORDER BY id',
      [org.id],
    );
    expect(rows[0]?.metadata).toEqual({
      name: [before.name, 'Acme'],
      'preferences.timezone': ['UTC', 'Asia/Karachi'],
    });
    expect(rows[1]?.metadata).toEqual({ 'ai.enabled': ['true', 'false'] });
  });

  test('cannot be reached through a route for a different permission', async () => {
    const { version } = await read();
    for (const body of [
      { requireMfa: true },
      { aiEnabled: false },
      { slug: 'x' },
      { preferences: { timezone: 'Mars/Base' } },
    ]) {
      expect((await patch('', body, version)).status).toBe(400);
    }
  });

  test('requiring two-step sign-in applies to everyone at once, but cannot lock out the person who does it', async () => {
    const member = await addMember(app, org, 'member');
    const { version } = await read();
    expect((await read(member.b)).id).toBe(org.id); // permissions are cached now
    expect((await patch('/security', { requireMfa: true }, version)).body.code).toBe('rule_violated');
    const safe = await addMember(app, org, 'owner');
    await admin.query('UPDATE identity.sessions SET mfa_verified_at = now() WHERE user_id = $1', [
      safe.userId,
    ]);
    expect((await patch('/security', { requireMfa: true }, version, safe.b)).status).toBe(200);
    expect((await read(member.b)).code).toBe('mfa_required');
    expect((await read(safe.b)).security.requireMfa).toBe(true);
  });
});

describe('plan limits', () => {
  const addProject = (orgId = org.id, userId = owner.userId) =>
    db.tenant({ orgId, userId }, async (tx) => {
      await app.get(Entitlements, { strict: false }).requireRoom(tx, orgId, 'projects');
      const key = `P${randomUUID().replace(/\D/g, '').slice(0, 7)}`;
      await tx.insertInto('projects').values({ org_id: orgId, key, name: 'P', created_by: userId }).execute();
    });
  const subscribe = (plan: string, status = 'active') =>
    admin.query('INSERT INTO core.subscriptions (org_id, plan_key, status) VALUES ($1, $2, $3)', [
      org.id,
      plan,
      status,
    ]);

  test('hold when several people take the last place together', async () => {
    const results = await Promise.allSettled(Array.from({ length: 8 }, () => addProject()));
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(3); // Free allows 3
    for (const result of results)
      if (result.status === 'rejected') expect(result.reason).toMatchObject({ code: 'limit_reached' });
    expect(await count('core.projects WHERE org_id = $1', [org.id])).toBe(3);
  });

  test('follow the subscription, and a downgrade deletes nothing', async () => {
    await subscribe('pro');
    for (let i = 0; i < 5; i++) await addProject();
    await admin.query(`UPDATE core.subscriptions SET status = 'unpaid' WHERE org_id = $1`, [org.id]);
    await expect(addProject()).rejects.toMatchObject({ code: 'limit_reached' });
    expect(await count('core.projects WHERE org_id = $1', [org.id])).toBe(5);
  });

  test('usage counts members, open invitations and this month only', async () => {
    await subscribe('pro');
    await setLimit(org.id, 'seats', 12);
    await addMember(app, org, 'member');
    await addProject();
    const invite = (offset: string) =>
      admin.query(
        `INSERT INTO core.invitations (org_id, email, role_id, token_hash, invited_by, expires_at)
         VALUES ($1, $2, $3, $4, $5, now() + $6::interval)`,
        [
          org.id,
          `${randomUUID()}@x.example`,
          org.roles.member,
          Buffer.from(randomUUID()),
          owner.userId,
          offset,
        ],
      );
    await invite('1 day');
    await invite('-1 day');
    await admin.query(
      `INSERT INTO core.usage_counters (org_id, metric, period_start, used) VALUES
       ($1, 'ai_credits_per_month', date_trunc('month', now() AT TIME ZONE 'UTC'), 7),
       ($1, 'ai_credits_per_month', date_trunc('month', now() AT TIME ZONE 'UTC') - interval '1 month', 900)`,
      [org.id],
    );
    expect((await owner.b.get(`/v1/orgs/${org.id}/usage`)).body).toEqual({
      plan: { key: 'pro', name: 'Pro' },
      limits: {
        seats: 12,
        projects: null,
        storageBytes: 107_374_182_400,
        apiRequestsPerMinute: null,
        aiCreditsPerMonth: 2000,
        auditRetentionDays: 365,
      },
      used: { seats: 3, projects: 1, storageBytes: 0, aiCreditsPerMonth: 7 },
    });
  });
});

describe('request quotas', () => {
  const me = async (b: Browser, inOrg = org) => (await b.get(`/v1/orgs/${inOrg.id}/me`)).status;

  test('one busy organization does not affect another, and outsiders cannot use up its share', async () => {
    await setLimit(org.id, 'api_requests_per_minute', 5);
    const colleague = await addMember(app, org, 'member');
    const quiet = await createOrgWithRoles();
    await setLimit(quiet.id, 'api_requests_per_minute', 5); // limited too, or a shared counter would go unnoticed
    const outsider = await addMember(app, quiet, 'owner');
    for (let i = 0; i < 10; i++) expect(await me(outsider.b)).toBe(404);
    const burst = await Promise.all(Array.from({ length: 12 }, (_, i) => me(i % 2 ? owner.b : colleague.b)));
    expect(burst.filter((status) => status === 200)).toHaveLength(5);
    expect(burst.filter((status) => status === 429)).toHaveLength(7);
    expect(await me(outsider.b, quiet)).toBe(200);
    // The person is not blocked, only their use of this organization.
    expect((await owner.b.get('/v1/me')).status).toBe(200);

    const refused = await owner.b.get(`/v1/orgs/${org.id}/me`);
    expect(refused.body).toMatchObject({
      code: 'rate_limited',
      detail: 'Your organization has reached 5 requests per minute',
    });
    expect(refused.headers).toMatchObject({ 'x-ratelimit-limit': '5', 'x-ratelimit-remaining': '0' });
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);
    expect(Number(refused.headers['retry-after'])).toBeLessThanOrEqual(120);
  });

  test('one person cannot use the whole share of their organization', async () => {
    const limited = await startApi({ USER_RATE_LIMIT_PER_MINUTE: '3' });
    const [x, y] = [await addMember(limited, org, 'member'), await addMember(limited, org, 'member')];
    const statuses: number[] = [];
    for (let i = 0; i < 5; i++) statuses.push(await me(x.b));
    expect(statuses).toEqual([200, 200, 200, 429, 429]);
    expect(await me(y.b)).toBe(200);
  });

  test('the previous minute still counts, in proportion', async () => {
    const redis = connectRedis(urls.cache, logger);
    await new Promise((resolve) => redis.once('ready', resolve));
    await setLimit(org.id, 'api_requests_per_minute', 1000);
    let seconds = Number((await redis.time())[0]);
    if (seconds % 60 > 55) await new Promise((resolve) => setTimeout(resolve, 6_000)); // too close to the turn
    seconds = Number((await redis.time())[0]);
    await redis.set(`org:${org.id}:requests:${Math.floor(seconds / 60) - 1}`, 1000, 'EX', 120);
    const answer = await owner.b.get(`/v1/orgs/${org.id}/me`);
    redis.disconnect();
    const expected = 1000 * ((seconds % 60) / 60);
    if (answer.status === 429) expect(expected).toBeLessThan(20);
    else expect(Math.abs(Number(answer.headers['x-ratelimit-remaining']) - expected)).toBeLessThan(40);
  });

  test('are off when Redis is down, instead of blocking everyone', async () => {
    await setLimit(org.id, 'api_requests_per_minute', 1);
    const degraded = await startApi({ REDIS_CACHE_URL: 'redis://127.0.0.1:1' });
    const { b } = await addMember(degraded, org, 'member');
    expect([await me(b), await me(b), await me(b)]).toEqual([200, 200, 200]);
  });
});

describe('retrying a POST', () => {
  const body = (name = `R ${randomUUID().slice(0, 8)}`) => ({
    scope: 'org',
    name,
    permissions: ['org.read'],
  });
  const create = (payload: object, key: string, b = owner.b, inOrg = org) =>
    b.send('POST', `/v1/orgs/${inOrg.id}/roles`, payload, { 'idempotency-key': key });
  const created = (name: string) => count('core.roles WHERE name = $1', [name]);
  const change = (key: string, set: string) =>
    admin.query(`UPDATE core.idempotency_keys SET ${set} WHERE key = $1`, [key]);

  test('returns the first answer and does nothing again', async () => {
    const [role, key] = [body(), randomUUID()];
    const first = await create(role, key);
    const second = await create(role, key);
    expect([first.status, second.status]).toEqual([201, 201]);
    expect(second.body).toEqual(first.body);
    expect(first.headers['idempotency-replayed']).toBeUndefined();
    expect(second.headers['idempotency-replayed']).toBe('true');
    expect(await created(role.name)).toBe(1);
  });

  test('even when both arrive at the same moment', async () => {
    // Two roles may not share a name, which would hide a second attempt. Its error would show, though.
    const [role, key] = [body(), randomUUID()];
    const answers = await Promise.all(Array.from({ length: 10 }, () => create(role, key)));
    for (const answer of answers) {
      if (answer.status === 409) expect(answer.body.code).toBe('request_in_progress');
      else expect(answer.status).toBe(201);
    }
    expect(
      answers.filter((answer) => answer.status === 201 && !answer.headers['idempotency-replayed']),
    ).toHaveLength(1);
    expect(await count(`core.audit_logs WHERE org_id = $1 AND action = 'role.created'`, [org.id])).toBe(1);
  });

  test('a key belongs to one request, one person and one organization', async () => {
    const [role, key] = [body(), randomUUID()];
    await create(role, key);
    expect((await create(body(), key)).body.code).toBe('idempotency_key_reused');
    const colleague = await addMember(app, org, 'owner');
    expect((await create(body(), key, colleague.b)).status).toBe(201);
    const second = await createOrgWithRoles();
    await admin.query(
      'INSERT INTO core.organization_members (org_id, user_id, role_id) VALUES ($1, $2, $3)',
      [second.id, owner.userId, second.roles.owner],
    );
    const elsewhere = await create(role, key, owner.b, second);
    expect(elsewhere.status).toBe(201);
    expect(elsewhere.headers['idempotency-replayed']).toBeUndefined();
    expect((await create(body(), 'short')).status).toBe(400);
  });

  test('after a failure runs again', async () => {
    const [role, key] = [body(), randomUUID()];
    const other = (await create(role, randomUUID())).body as { id: string };
    expect((await create(role, key)).status).toBe(409); // the name is taken
    await owner.b.send('DELETE', `/v1/orgs/${org.id}/roles/${other.id}`);
    expect((await create(role, key)).status).toBe(201);
  });

  test('after a crash: repeats what was not done, never what was', async () => {
    const [done, lost, key, second] = [body(), body(), randomUUID(), randomUUID()];
    await create(done, key);
    await change(key, 'response_status = NULL, response_body = NULL'); // died between commit and saving the answer
    // At first it looks like an attempt that is just about to save its answer.
    expect((await create(done, key)).body.code).toBe('request_in_progress');
    await change(key, `applied_at = now() - interval '6 seconds'`);
    expect((await create(done, key)).body.code).toBe('already_applied');
    await change(key, `created_at = now() - interval '2 minutes'`);
    expect((await create(done, key)).body.code).toBe('already_applied');
    expect(await created(done.name)).toBe(1);

    await create(lost, second);
    await admin.query('DELETE FROM core.roles WHERE name = $1', [lost.name]);
    await change(second, 'response_status = NULL, response_body = NULL, applied_at = NULL'); // died before the commit
    expect((await create(lost, second)).body.code).toBe('request_in_progress');
    await change(second, `created_at = now() - interval '2 minutes'`);
    expect((await create(lost, second)).status).toBe(201);
  });

  test('an attempt that was taken for dead cannot finish after its replacement', async () => {
    const scope = { orgId: org.id, userId: owner.userId };
    const slow = requestClaim.run({ id: randomUUID(), ...scope }, () =>
      db.tenant(scope, (tx) =>
        tx.insertInto('labels').values({ org_id: org.id, name: 'late', color: '#112233' }).execute(),
      ),
    );
    await expect(slow).rejects.toMatchObject({ code: 'request_in_progress' });
    expect(await count(`core.labels WHERE org_id = $1`, [org.id])).toBe(0);
  });

  test('gives nothing to someone who has lost access since', async () => {
    const admins = await addMember(app, org, 'admin');
    const [role, key] = [body(), randomUUID()];
    expect((await create(role, key, admins.b)).status).toBe(201);
    const version = await admin.query<{ version: number }>(
      'SELECT version FROM core.organization_members WHERE user_id = $1',
      [admins.userId],
    );
    await owner.b.send(
      'PUT',
      `/v1/orgs/${org.id}/members/${admins.userId}/role`,
      { roleId: org.roles.viewer },
      { 'if-match': `"${version.rows[0]?.version ?? 0}"` },
    );
    expect((await create(role, key, admins.b)).status).toBe(403);
  });
});
