import { Injectable } from '@nestjs/common';
import { sql } from 'kysely';

import { Keyring } from '../../../platform/crypto/keyring.js';
import { CoreDb } from '../../../platform/database/core-db.js';
import { Mailer } from '../../../platform/email/mailer.js';
import { plainName } from '../../../platform/email/plain-name.js';
import type { DomainEvent, ExternalConsumer } from '../../../platform/events/event.js';
import { invitationSent } from '../application/invitations.js';

/** Sends invitations. The link is completed here, moments before sending. */
@Injectable()
export class InvitationEmail implements ExternalConsumer {
  readonly name = 'invitation-email';
  readonly eventTypes = [invitationSent];

  constructor(
    private readonly db: CoreDb,
    private readonly keyring: Keyring,
    private readonly mailer: Mailer,
    private readonly webUrl: string,
  ) {}

  async deliver(event: DomainEvent): Promise<void> {
    const { orgId, aggregateId } = event;
    if (!orgId) return;
    const invitation = await this.db.tenant({ orgId, userId: null }, (tx) =>
      tx
        .selectFrom('invitations as i')
        .innerJoin('organizations as o', 'o.id', 'i.org_id')
        .innerJoin('identity.users as u', 'u.id', 'i.invited_by')
        .select(['i.email', 'i.token_hash', 'o.name', 'u.display_name'])
        .where('i.org_id', '=', orgId)
        .where('i.id', '=', aggregateId)
        .where('i.accepted_at', 'is', null)
        .where('i.revoked_at', 'is', null)
        .where('i.expires_at', '>', sql<Date>`now()`)
        .executeTakeFirst(),
    );
    // Accepted or revoked while it waited in the queue: a dead link helps nobody.
    if (!invitation) return;
    const token = this.keyring.findLinkToken('invitation', aggregateId, invitation.token_hash);
    const [organization, inviter] = [plainName(invitation.name), plainName(invitation.display_name)];
    await this.mailer.send({
      id: event.id,
      to: invitation.email,
      subject: `Invitation to join ${organization}`,
      // After a #, so browsers do not send the token to servers or pass it on to other sites.
      text: `Hello,

${inviter} invites you to join "${organization}".

Open this link to accept. It works for 7 days, and only for this address.

${this.webUrl}/invitations/accept#token=${token}

If you do not know ${inviter}, ignore this email. Nothing happens unless you accept.
`,
    });
  }
}
