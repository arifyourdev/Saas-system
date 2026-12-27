import { appendEvent } from '../../../platform/events/event.js';
import type { IdentityTx } from '../../../platform/database/identity-db.js';

export const emailRequested = 'user.email_requested';

export const emailTemplates = [
  'complete_registration',
  'already_registered',
  'reset_password',
  'new_device',
  'password_changed',
  'mfa_enabled',
  'mfa_disabled',
  'session_stolen',
  'identity_linked',
] as const;
export type EmailTemplate = (typeof emailTemplates)[number];

/** Asks the worker to send an email once this transaction commits. Holds no address and no secret link. */
export async function requestEmail(
  tx: IdentityTx,
  userId: string,
  template: EmailTemplate,
  extra: { linkId?: string; device?: string } = {},
): Promise<void> {
  await appendEvent(tx, {
    type: emailRequested,
    orgId: null,
    aggregateId: userId,
    payload: { template, ...extra },
  });
}
