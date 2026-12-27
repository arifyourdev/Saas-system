import { Inject, Injectable } from '@nestjs/common';
import { z } from 'zod';

import { IdentityDb } from '../../../platform/database/identity-db.js';
import { Mailer } from '../../../platform/email/mailer.js';
import type { DomainEvent, ExternalConsumer } from '../../../platform/events/event.js';
import { Links } from '../application/links.js';
import { emailRequested, emailTemplates, type EmailTemplate } from '../application/notices.js';
import { IDENTITY_CONFIG, type IdentityWorkerConfig } from '../identity.config.js';

const payloadSchema = z.object({
  template: z.enum(emailTemplates),
  linkId: z.uuid().optional(),
  device: z.string().optional(),
});

/** Writes and sends account emails. Links are completed here, moments before sending. */
@Injectable()
export class EmailConsumer implements ExternalConsumer {
  readonly name = 'identity-email';
  readonly eventTypes = [emailRequested];

  constructor(
    private readonly db: IdentityDb,
    private readonly links: Links,
    private readonly mailer: Mailer,
    @Inject(IDENTITY_CONFIG) private readonly config: IdentityWorkerConfig,
  ) {}

  async deliver(event: DomainEvent): Promise<void> {
    const { template, linkId, device } = payloadSchema.parse(event.payload);
    const message = await this.db.transaction(async (tx) => {
      const user = await tx
        .selectFrom('identity.users')
        .select(['email', 'display_name', 'email_verified_at'])
        .where('id', '=', event.aggregateId)
        .where('status', '=', 'active')
        .executeTakeFirst();
      if (!user?.email) return null;
      const token = linkId ? await this.links.tokenFor(tx, linkId) : null;
      // Used, replaced or expired while waiting in the queue: a dead link helps nobody.
      if (linkId && !token) return null;
      return { to: user.email, name: user.email_verified_at ? user.display_name : null, token };
    });
    if (!message) return;
    const { subject, body } = write(template, this.config.WEB_URL, message.token ?? '', device ?? '');
    const greeting = message.name ? `Hello ${message.name},` : 'Hello,';
    await this.mailer.send({ to: message.to, subject, text: `${greeting}\n\n${body}\n`, id: event.id });
  }
}

function write(
  template: EmailTemplate,
  web: string,
  token: string,
  device: string,
): { subject: string; body: string } {
  const notYou = `If this was not you, reset your password now: ${web}/password/forgot`;
  // After a #, so browsers do not send the token to servers or pass it on to other sites.
  const link = (path: string) => `${web}${path}#token=${token}`;
  switch (template) {
    case 'complete_registration':
      return {
        subject: 'Finish creating your account',
        body: `Open this link to choose a name and password. It works once, for 24 hours.\n\n${link('/register/complete')}\n\nIf you did not ask for this, ignore this email.`,
      };
    case 'already_registered':
      return {
        subject: 'You already have an account',
        body: `Someone, probably you, tried to register with this address. You already have an account.\n\nSign in: ${web}/login\nForgot your password: ${web}/password/forgot`,
      };
    case 'reset_password':
      return {
        subject: 'Reset your password',
        body: `Open this link to choose a new password. It works once, for one hour.\n\n${link('/password/reset')}\n\nIf you did not ask for this, ignore this email. Your password has not changed.`,
      };
    case 'new_device':
      return {
        subject: 'New sign-in to your account',
        body: `Your account was just used from a new device: ${device}.\n\n${notYou}`,
      };
    case 'password_changed':
      return {
        subject: 'Your password was changed',
        body: `Your password was just changed and other sessions were signed out.\n\n${notYou}`,
      };
    case 'mfa_enabled':
      return {
        subject: 'Two-step sign-in is on',
        body: `Two-step sign-in was just turned on for your account.\n\n${notYou}`,
      };
    case 'mfa_disabled':
      return {
        subject: 'Two-step sign-in is off',
        body: `Two-step sign-in was just turned off for your account.\n\n${notYou}`,
      };
    case 'session_stolen':
      return {
        subject: 'We ended one of your sessions',
        body: `An old sign-in token for your account was used a second time. That can mean someone copied it, so we ended that session. Please sign in again.\n\nIf you see this more than once, reset your password: ${web}/password/forgot`,
      };
    case 'identity_linked':
      return {
        subject: 'A new way to sign in was added',
        body: `You can now sign in to your account with ${device}.\n\n${notYou}`,
      };
  }
}
