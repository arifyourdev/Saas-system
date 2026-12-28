import { z } from 'zod';

import { emailSchema } from './auth.js';
import { pageQuerySchema } from './pagination.js';

export const invitationStatuses = ['open', 'expired', 'accepted', 'revoked'] as const;
export type InvitationStatus = (typeof invitationStatuses)[number];

export const invitationSchema = z
  .object({
    id: z.uuid(),
    email: z.string(),
    role: z.object({ id: z.uuid(), name: z.string() }),
    invitedBy: z.object({ userId: z.uuid(), displayName: z.string() }),
    status: z.enum(invitationStatuses),
    createdAt: z.iso.datetime(),
    expiresAt: z.iso.datetime(),
  })
  .meta({ id: 'Invitation' });
export type Invitation = z.infer<typeof invitationSchema>;

export const invitationListSchema = z
  .object({ data: z.array(invitationSchema), nextCursor: z.string().nullable() })
  .meta({ id: 'InvitationList' });
export const invitationQuerySchema = pageQuerySchema.extend({
  status: z.enum(invitationStatuses).default('open'),
});
export type InvitationQuery = z.infer<typeof invitationQuerySchema>;

export const createInvitationSchema = z.strictObject({ email: emailSchema, roleId: z.uuid() });

/** In the body, not the address: addresses end up in logs. */
export const invitationTokenSchema = z.strictObject({ token: z.string().length(43) });

/** What the holder of a link sees before accepting. */
export const invitationPreviewSchema = z
  .object({
    organizationName: z.string(),
    invitedBy: z.string(),
    roleName: z.string(),
    email: z.string(),
    expiresAt: z.iso.datetime(),
  })
  .meta({ id: 'InvitationPreview' });
export type InvitationPreview = z.infer<typeof invitationPreviewSchema>;

/** Open invitations to an address that you proved to be yours. */
export const receivedInvitationListSchema = z
  .object({ data: z.array(invitationPreviewSchema.omit({ email: true }).extend({ id: z.uuid() })) })
  .meta({ id: 'ReceivedInvitationList' });
