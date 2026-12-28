import { randomUUID } from 'node:crypto';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import type { AuditEntry } from '@saas/contracts';
import { beforeAll, beforeEach, describe, expect, test } from 'vitest';

import { addMember, admin, createOrgWithRoles, everyPage, ifMatch, startApi, type Org } from './support.js';

type Person = Awaited<ReturnType<typeof addMember>>;

let app: NestFastifyApplication;
let org: Org;
let url: string;
let owner: Person;

beforeAll(async () => {
  app = await startApi();
});
beforeEach(async () => {
  org = await createOrgWithRoles();
  url = `/v1/orgs/${org.id}/audit-log`;
  owner = await addMember(app, org, 'owner', 'Olivia Owner');
});

const list = async (query: Record<string, string> = {}, b = owner.b): Promise<AuditEntry[]> => {
  const answer = await b.get(`${url}?${new URLSearchParams(query).toString()}`);
  expect(answer.status, JSON.stringify(answer.body)).toBe(200);
  return answer.body.data as AuditEntry[];
};

describe('the audit log', () => {
  test('says who did what to whom, from where, and what changed', async () => {
    const { userId } = await addMember(app, org, 'viewer');
    const change = { roleId: org.roles.member };
    const path = `/v1/orgs/${org.id}/members/${userId}/role`;
    const answer = await owner.b.send('PUT', path, change, ifMatch(1));
    expect(answer.status, JSON.stringify(answer.body)).toBe(200);
    expect(await list()).toEqual([
      {
        id: expect.any(String),
        at: expect.any(String),
        actor: { userId: owner.userId, displayName: 'Olivia Owner' },
        actorType: 'user',
        action: 'member.role_changed',
        targetType: 'member',
        targetId: userId,
        metadata: { from: org.roles.viewer, to: org.roles.member },
        ip: owner.b.ip,
        requestId: answer.headers['x-request-id'],
      },
    ]);
  });

  test('can be searched, and read page by page', async () => {
    const [target, stranger] = [randomUUID(), randomUUID()];
    await admin.query(
      `INSERT INTO core.audit_logs
         (org_id, occurred_at, actor_type, actor_user_id, action, target_type, target_id)
       SELECT $1, date_trunc('day', now()) - (i / 2) * interval '1 hour',
         CASE WHEN i % 3 = 0 THEN 'system' ELSE 'user' END, CASE WHEN i % 3 = 0 THEN NULL ELSE $2::uuid END,
         CASE WHEN i % 2 = 0 THEN 'role.updated' ELSE 'team.created' END,
         CASE WHEN i % 2 = 0 THEN 'role' ELSE 'team' END, CASE WHEN i < 4 THEN $3::uuid END
       FROM generate_series(0, 9) i`,
      [org.id, owner.userId, target],
    );
    const all = await list();
    expect(all).toHaveLength(10);
    expect(all.map((entry) => entry.at)).toEqual(
      all
        .map((entry) => entry.at)
        .sort()
        .reverse(),
    );
    // Two of them always happened at the same moment, and none may be lost between pages.
    expect(await everyPage(owner.b, url)).toEqual(all);
    expect(await everyPage(owner.b, `${url}?action=role.updated`)).toHaveLength(5);

    const matching = async (query: Record<string, string>) => (await list(query)).length;
    expect(await matching({ targetType: 'team' })).toBe(5);
    expect(await matching({ targetId: target })).toBe(4);
    expect(await matching({ targetId: target, action: 'role.updated' })).toBe(2);
    expect(await matching({ actorUserId: owner.userId })).toBe(6);
    expect(await matching({ actorUserId: stranger })).toBe(0);
    const [newest, , third] = all;
    expect(await matching({ from: newest?.at ?? '' })).toBe(2);
    expect(await matching({ to: newest?.at ?? '' })).toBe(8);
    expect(await matching({ from: third?.at ?? '', to: newest?.at ?? '' })).toBe(2);
  });

  test('refuses what it does not understand', async () => {
    for (const query of [
      'action=%25',
      'actorUserId=me',
      'from=yesterday',
      'from=2026-01-01',
      'targetId=1',
      'cursor=x',
      'limit=1000',
    ]) {
      expect((await owner.b.get(`${url}?${query}`)).status, query).toBe(400);
    }
  });

  test('is only for those who may read it, and only for their own organization', async () => {
    const other = await createOrgWithRoles();
    const boss = await addMember(app, other, 'owner');
    await admin.query(
      `INSERT INTO core.audit_logs (org_id, actor_type, action, target_type) VALUES ($1, 'system', 'role.updated', 'role')`,
      [org.id],
    );
    expect(await list()).toHaveLength(1);
    expect((await boss.b.get(`/v1/orgs/${other.id}/audit-log`)).body.data).toEqual([]);
    expect((await boss.b.get(url)).status).toBe(404);
    for (const role of ['member', 'viewer'] as const) {
      expect((await (await addMember(app, org, role)).b.get(url)).status, role).toBe(403);
    }
  });
});
