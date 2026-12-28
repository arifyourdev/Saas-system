import { randomUUID } from 'node:crypto';

import { Injectable } from '@nestjs/common';
import type {
  Invitation,
  InvitationPreview,
  InvitationQuery,
  InvitationStatus,
  OrganizationSummary,
} from '@saas/contracts';
import { sql } from 'kysely';

import { AttemptLimiter } from '../../../platform/cache/attempt-limiter.js';
import { Keyring, sha256 } from '../../../platform/crypto/keyring.js';
import { CoreDb, type TenantTx, type Tx } from '../../../platform/database/core-db.js';
import { AppError } from '../../../platform/errors/app-error.js';
import { isConstraint } from '../../../platform/errors/problem.js';
import { appendEvent } from '../../../platform/events/event.js';
import type { OrgAccess, Principal } from '../../../platform/http/access.js';
import { readPage } from '../../../platform/http/page.js';
import {
  AccessChanges,
  holds,
  readAssignableRole,
  readOrgAccess,
  readRole,
  requireHeld,
} from '../../access/index.js';
import { recordAudit } from '../../audit/index.js';
import { Entitlements } from '../../entitlements/index.js';

export const invitationSent = 'invitation.sent';
const expiry = sql<Date>`now() + interval '7 days'`;
const status = sql<InvitationStatus>`case
  when i.accepted_at is not null then 'accepted'
  when i.revoked_at is not null then 'revoked'
  when i.expires_at <= now() then 'expired'
  else 'open' end`;

/**
 * Each invitation is an email we send to an address that somebody typed. These keep the feature from being
 * used to flood one person, or to send mail to thousands. Refused attempts count too.
 */
const perAddress = { free: 5, baseSeconds: 3_600, maxSeconds: 86_400, forgetSeconds: 86_400 };
const perSender = { free: 100, baseSeconds: 60, maxSeconds: 3_600, forgetSeconds: 3_600 };

@Injectable()
export class Invitations {
  constructor(
    private readonly db: CoreDb,
    private readonly changes: AccessChanges,
    private readonly entitlements: Entitlements,
    private readonly keyring: Keyring,
    private readonly limiter: AttemptLimiter,
  ) {}

  async list(access: OrgAccess, { status: wanted, ...page }: InvitationQuery) {
    const { rows, nextCursor } = await this.db.tenant(access, (tx) =>
      readPage(selectInvitations(tx, access.orgId).where(status, '=', wanted), page, {
        by: sql`i.created_at`,
        type: 'timestamptz',
        descending: true,
        id: sql`i.id`,
      }),
    );
    return { data: rows.map(toInvitation), nextCursor };
  }

  async create(access: OrgAccess, input: { email: string; roleId: string }): Promise<Invitation> {
    const { orgId, userId } = access;
    await this.slowDown(access, input.email);
    try {
      return await this.changes.run(access, 'member.invite', async (tx, actor) => {
        const role = await readAssignableRole(tx, actor, input.roleId);
        await this.requireNewcomer(tx, orgId, input.email);
        // The database allows one unanswered invitation for each address, and does not look at the clock.
        await tx
          .updateTable('invitations')
          .set({ revoked_at: sql<Date>`now()` })
          .where('org_id', '=', orgId)
          .where(sql`lower(email)`, '=', input.email)
          .where('accepted_at', 'is', null)
          .where('revoked_at', 'is', null)
          .where('expires_at', '<=', sql<Date>`now()`)
          .execute();
        await this.entitlements.requireRoom(tx, orgId, 'seats');
        const id = randomUUID();
        await tx
          .insertInto('invitations')
          .values({
            org_id: orgId,
            id,
            email: input.email,
            role_id: role.id,
            token_hash: this.keyring.linkToken('invitation', id).hash,
            invited_by: userId,
            expires_at: expiry,
          })
          .execute();
        await this.sent(tx, access, id, 'invitation.created', { roleId: role.id });
        return await readInvitation(tx, orgId, id);
      });
    } catch (error) {
      if (isConstraint(error, 'invitations_one_pending')) {
        throw new AppError('conflict', 'This address already has an open invitation. Send that one again');
      }
      throw error;
    }
  }

  /** Sends the same link again and gives it another seven days. */
  async resend(access: OrgAccess, id: string): Promise<Invitation> {
    const { orgId, userId } = access;
    const { email } = await this.db.tenant(access, (tx) => readUnanswered(tx, orgId, id));
    await this.slowDown(access, email);
    return await this.changes.run(access, 'member.invite', async (tx, actor) => {
      const invitation = await readUnanswered(tx, orgId, id);
      await readAssignableRole(tx, actor, invitation.role.id);
      // An expired invitation gave its seat back.
      if (invitation.status === 'expired') await this.entitlements.requireRoom(tx, orgId, 'seats');
      await tx
        .updateTable('invitations')
        .set({
          expires_at: expiry,
          token_hash: this.keyring.linkToken('invitation', id).hash,
          // Accepting depends on the rights of the inviter, and that is now whoever sent it last.
          invited_by: userId,
        })
        .where('org_id', '=', orgId)
        .where('id', '=', id)
        .execute();
      await this.sent(tx, access, id, 'invitation.resent', { roleId: invitation.role.id });
      return await readInvitation(tx, orgId, id);
    });
  }

  async revoke(access: OrgAccess, id: string): Promise<void> {
    const { orgId, userId } = access;
    await this.changes.run(access, 'member.invite', async (tx, actor) => {
      const { role } = await readUnanswered(tx, orgId, id);
      requireHeld(actor, (await readRole(tx, orgId, role.id)).permissions);
      await tx
        .updateTable('invitations')
        .set({ revoked_at: sql<Date>`now()` })
        .where('org_id', '=', orgId)
        .where('id', '=', id)
        .execute();
      const target = { targetType: 'invitation', targetId: id };
      await recordAudit(tx, { orgId, actorUserId: userId, action: 'invitation.revoked', ...target });
    });
  }

  /** What an invitation is for. The link is the proof, so its holder need not be signed in. */
  async preview(token: string): Promise<InvitationPreview> {
    const { orgId, id } = await this.find(token);
    const row = await this.db.tenant({ orgId, userId: null }, (tx) =>
      selectInvitations(tx, orgId)
        .innerJoin('organizations as o', 'o.id', 'i.org_id')
        .select('o.name as org_name')
        .where('i.id', '=', id)
        .where(status, '=', 'open')
        .where('o.status', '=', 'active')
        .where('o.deleted_at', 'is', null)
        .executeTakeFirst(),
    );
    if (!row) throw new AppError('invalid_link');
    return {
      organizationName: row.org_name,
      invitedBy: row.inviter_name,
      roleName: row.role_name,
      email: row.email,
      expiresAt: row.expires_at.toISOString(),
    };
  }

  /** Accepting twice gives the same answer, because the first one may have been lost. */
  async accept(principal: Principal, token: string): Promise<OrganizationSummary> {
    return await this.join(principal, await this.find(token));
  }

  /** What the caller's own address was invited to. They have proved that it is theirs, so they need no link. */
  async listMine({ userId }: Principal) {
    const rows = await this.db.user(userId, selectMine);
    return {
      data: rows.map((row) => ({
        id: row.invitation_id,
        organizationName: row.organization_name,
        invitedBy: row.invited_by,
        roleName: row.role_name,
        expiresAt: row.expires_at.toISOString(),
      })),
    };
  }

  async acceptMine(principal: Principal, id: string): Promise<OrganizationSummary> {
    const rows = await this.db.user(principal.userId, selectMine);
    const mine = rows.find((row) => row.invitation_id === id);
    if (!mine) throw new AppError('not_found');
    return await this.join(principal, { orgId: mine.org_id, id });
  }

  private async join(
    { userId }: Principal,
    { orgId, id }: { orgId: string; id: string },
  ): Promise<OrganizationSummary> {
    return await this.changes.inTurn({ orgId, userId }, async (tx) => {
      const invitation = await readInvitation(tx, orgId, id);
      const organization = await tx
        .selectFrom('organizations')
        .select(['id', 'slug', 'name'])
        .where('id', '=', orgId)
        .where('status', '=', 'active')
        .where('deleted_at', 'is', null)
        .executeTakeFirst();
      if (!organization) throw new AppError('invalid_link');

      // Whoever holds the link must also own the address, or a forwarded email would let anyone in.
      const user = await tx
        .selectFrom('identity.users')
        .select('email')
        .where('id', '=', userId)
        .executeTakeFirstOrThrow();
      if (user.email?.toLowerCase() !== invitation.email.toLowerCase()) {
        throw new AppError('forbidden', 'This invitation is for another address. Sign in with that one');
      }
      const member = await tx
        .selectFrom('organization_members')
        .select('status')
        .where('org_id', '=', orgId)
        .where('user_id', '=', userId)
        .executeTakeFirst();
      if (invitation.status === 'accepted' && member?.status === 'active') return organization;
      if (invitation.status !== 'open') throw new AppError('invalid_link');
      if (member?.status === 'suspended') {
        throw new AppError(
          'rule_violated',
          'Your membership is suspended. Ask an administrator to restore it',
        );
      }

      // The inviter may have been demoted since. What they can no longer give, their invitation cannot either.
      const inviter = await readOrgAccess(tx, orgId, invitation.invitedBy.userId);
      const role = await readRole(tx, orgId, invitation.role.id);
      if (!inviter?.permissions.has('member.invite') || !holds(inviter, role.permissions)) {
        throw new AppError('invalid_link', 'This invitation is no longer valid. Ask for a new one');
      }

      // No check for a free seat: the open invitation was holding this one.
      await tx
        .insertInto('organization_members')
        .values({ org_id: orgId, user_id: userId, role_id: role.id })
        .onConflict((conflict) =>
          conflict.columns(['org_id', 'user_id']).doUpdateSet({
            role_id: role.id,
            status: 'active',
            removed_at: null,
            joined_at: sql<Date>`now()`,
          }),
        )
        .execute();
      await tx
        .updateTable('invitations')
        .set({ accepted_at: sql<Date>`now()` })
        .where('org_id', '=', orgId)
        .where('id', '=', id)
        .execute();
      await recordAudit(tx, {
        orgId,
        actorUserId: userId,
        action: 'member.joined',
        targetType: 'member',
        targetId: userId,
        metadata: { invitationId: id, invitedBy: invitation.invitedBy.userId, roleId: role.id },
      });
      await appendEvent(tx, {
        type: 'member.added',
        orgId,
        aggregateId: userId,
        payload: { roleId: role.id },
      });
      return organization;
    });
  }

  private async find(token: string): Promise<{ orgId: string; id: string }> {
    const { rows } = await this.db.anonymous((tx) =>
      sql<{ orgId: string; id: string }>`
        select org_id as "orgId", invitation_id as id from app.find_invitation(${sha256(token)})`.execute(tx),
    );
    if (!rows[0]) throw new AppError('invalid_link');
    return rows[0];
  }

  private async slowDown({ orgId, userId }: OrgAccess, email: string): Promise<void> {
    const address = sha256(email.toLowerCase()).toString('hex');
    const wait =
      (await this.limiter.attempt(`invite:${orgId}:${address}`, perAddress)) ||
      (await this.limiter.attempt(`invite:${userId}`, perSender));
    if (wait > 0) throw new AppError('rate_limited', 'Too many invitations sent', undefined, wait);
  }

  private async requireNewcomer(tx: TenantTx, orgId: string, email: string): Promise<void> {
    const member = await tx
      .selectFrom('organization_members as m')
      .innerJoin('identity.users as u', 'u.id', 'm.user_id')
      .select('m.status')
      .where('m.org_id', '=', orgId)
      .where('m.status', '!=', 'removed')
      .where(sql`lower(u.email)`, '=', email)
      .executeTakeFirst();
    if (!member) return;
    throw new AppError(
      'conflict',
      member.status === 'active' ? 'Already a member' : 'This member is suspended. Restore them instead',
    );
  }

  /** The address is left out of the audit log and the event. Both refer to the invitation instead. */
  private async sent(
    tx: TenantTx,
    { orgId, userId }: OrgAccess,
    id: string,
    action: string,
    metadata: { roleId: string },
  ): Promise<void> {
    const target = { targetType: 'invitation', targetId: id };
    await recordAudit(tx, { orgId, actorUserId: userId, action, ...target, metadata });
    await appendEvent(tx, { type: invitationSent, orgId, aggregateId: id, payload: {} });
  }
}

interface MyInvitation {
  org_id: string;
  invitation_id: string;
  organization_name: string;
  invited_by: string;
  role_name: string;
  expires_at: Date;
}

const selectMine = async (tx: Tx): Promise<MyInvitation[]> =>
  (await sql<MyInvitation>`select * from app.my_invitations()`.execute(tx)).rows;

const selectInvitations = (tx: TenantTx, orgId: string) =>
  tx
    .selectFrom('invitations as i')
    .innerJoin('roles as r', (join) =>
      join.onRef('r.org_id', '=', 'i.org_id').onRef('r.id', '=', 'i.role_id'),
    )
    .innerJoin('identity.users as u', 'u.id', 'i.invited_by')
    .select([
      'i.id',
      'i.email',
      'i.role_id',
      'r.name as role_name',
      'i.invited_by',
      'u.display_name as inviter_name',
      'i.created_at',
      'i.expires_at',
      status.as('status'),
    ])
    .where('i.org_id', '=', orgId);

type InvitationRow = Awaited<ReturnType<ReturnType<typeof selectInvitations>['executeTakeFirstOrThrow']>>;

async function readInvitation(tx: TenantTx, orgId: string, id: string): Promise<Invitation> {
  const row = await selectInvitations(tx, orgId).where('i.id', '=', id).executeTakeFirst();
  if (!row) throw new AppError('not_found');
  return toInvitation(row);
}

async function readUnanswered(tx: TenantTx, orgId: string, id: string): Promise<Invitation> {
  const invitation = await readInvitation(tx, orgId, id);
  if (invitation.status === 'accepted' || invitation.status === 'revoked') {
    throw new AppError('rule_violated', `This invitation was already ${invitation.status}`);
  }
  return invitation;
}

const toInvitation = (row: InvitationRow): Invitation => ({
  id: row.id,
  email: row.email,
  role: { id: row.role_id, name: row.role_name },
  invitedBy: { userId: row.invited_by, displayName: row.inviter_name },
  status: row.status,
  createdAt: row.created_at.toISOString(),
  expiresAt: row.expires_at.toISOString(),
});
