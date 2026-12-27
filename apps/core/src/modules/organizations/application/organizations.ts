import { createHash, randomBytes, randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import { slugSchema, type Organization, type PageQuery } from '@saas/contracts';
import { sql } from 'kysely';

import { CoreDb, type TenantTx } from '../../../platform/database/core-db.js';
import { AppError } from '../../../platform/errors/app-error.js';
import { appendEvent } from '../../../platform/events/event.js';
import type { OrgAccess, Principal } from '../../../platform/http/access.js';
import { readPage } from '../../../platform/http/page.js';
import { AccessChanges } from '../../access/index.js';
import { recordAudit } from '../../audit/index.js';
import { slugFrom } from '../domain/slug.js';
import { readOrganization } from './settings.js';

/** Enough for anyone's real work, and an end to creating free organizations by the thousand. */
const maxOwned = 10;

@Injectable()
export class Organizations {
  constructor(
    private readonly db: CoreDb,
    private readonly changes: AccessChanges,
  ) {}

  /** For the switcher: the organizations this person can open. */
  async listMine(principal: Principal, page: PageQuery) {
    return await this.db.user(principal.userId, (tx) =>
      readPage(
        tx
          .selectFrom('organization_members as m')
          .innerJoin('organizations as o', 'o.id', 'm.org_id')
          .select(['o.id', 'o.slug', 'o.name'])
          .where('m.user_id', '=', principal.userId)
          .where('m.status', '=', 'active')
          .where('o.status', '=', 'active')
          .where('o.deleted_at', 'is', null),
        page,
        { by: sql`lower(o.name)`, type: 'text', id: sql`o.id` },
      ),
    );
  }

  /**
   * Creates an organization with its built-in roles and the caller as owner. A retry key gives the
   * organization a fixed ID, so the same request sent twice arrives at the same organization.
   */
  async create(
    { userId }: Principal,
    input: { name: string; slug?: string | undefined },
    retryKey: string | undefined,
  ): Promise<Organization> {
    const orgId = retryKey === undefined ? randomUUID() : uuidFrom(`organization:${userId}:${retryKey}`);
    return await this.db.tenant({ orgId, userId }, async (tx) => {
      // One at a time for each person, or parallel requests could all pass the limit.
      await sql`select pg_advisory_xact_lock(hashtextextended(${`owner:${userId}`}, 0))`.execute(tx);
      const earlier = await tx
        .selectFrom('organizations')
        .select(['name', 'deleted_at'])
        .where('id', '=', orgId)
        .executeTakeFirst();
      if (earlier) {
        if (earlier.name !== input.name || earlier.deleted_at) throw new AppError('idempotency_key_reused');
        return await readOrganization(tx, orgId);
      }
      const { rows } = await sql<{ owned: number }>`select app.count_owned_organizations() as owned`.execute(
        tx,
      );
      if ((rows[0]?.owned ?? 0) >= maxOwned) {
        throw new AppError('rule_violated', `One person can own up to ${maxOwned} organizations`);
      }
      await insertWithSlug(tx, orgId, input);
      const role = await sql<{ id: string }>`select app.provision_organization_roles() as id`.execute(tx);
      const ownerRole = role.rows[0]?.id ?? '';
      await tx
        .insertInto('organization_members')
        .values({ org_id: orgId, user_id: userId, role_id: ownerRole })
        .execute();
      const about = { orgId, targetType: 'organization', targetId: orgId, actorUserId: userId };
      await recordAudit(tx, { ...about, action: 'organization.created', metadata: { name: input.name } });
      await appendEvent(tx, { type: 'organization.created', orgId, aggregateId: orgId, payload: {} });
      return await readOrganization(tx, orgId);
    });
  }

  /** Closes the organization to everyone at once. Its data is deleted for good 30 days later. */
  async close(access: OrgAccess): Promise<void> {
    const { orgId, userId } = access;
    await this.changes.run(access, 'org.delete', async (tx) => {
      await tx
        .updateTable('invitations')
        .set({ revoked_at: sql<Date>`now()` })
        .where('org_id', '=', orgId)
        .where('accepted_at', 'is', null)
        .where('revoked_at', 'is', null)
        .execute();
      await recordAudit(tx, {
        orgId,
        actorUserId: userId,
        action: 'organization.closed',
        targetType: 'organization',
        targetId: orgId,
      });
      await appendEvent(tx, { type: 'organization.closed', orgId, aggregateId: orgId, payload: {} });
      await tx
        .updateTable('organizations')
        .set({ deleted_at: sql<Date>`now()` })
        .where('id', '=', orgId)
        .execute();
    });
  }
}

async function insertWithSlug(
  tx: TenantTx,
  id: string,
  { name, slug }: { name: string; slug?: string | undefined },
): Promise<void> {
  const base = slugFrom(name) ?? 'org';
  const suffix = () => randomBytes(3).toString('hex');
  const candidates = slug ? [slug] : [base, `${base}-${suffix()}`, `${base}-${suffix()}`];
  for (const candidate of candidates.filter((value) => slugSchema.safeParse(value).success)) {
    const inserted = await tx
      .insertInto('organizations')
      .values({ id, name, slug: candidate })
      .onConflict((conflict) => conflict.column('slug').doNothing())
      .executeTakeFirst();
    if (inserted.numInsertedOrUpdatedRows === 1n) return;
  }
  throw new AppError('conflict', 'Another organization has this address', [
    { path: 'slug', message: 'Already taken' },
  ]);
}

/** Always the same UUID for the same text. Version 8 is the one meant for custom schemes. */
function uuidFrom(text: string): string {
  const bytes = createHash('sha256').update(text).digest().subarray(0, 16);
  bytes[6] = ((bytes[6] ?? 0) & 0x0f) | 0x80;
  bytes[8] = ((bytes[8] ?? 0) & 0x3f) | 0x80;
  return bytes.toString('hex').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
}
