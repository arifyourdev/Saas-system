import { z } from 'zod';

import { pageQuerySchema, searchTextSchema } from './pagination.js';

export const memberStatuses = ['active', 'suspended', 'removed'] as const;
export type MemberStatus = (typeof memberStatuses)[number];

export const memberSchema = z
  .object({
    userId: z.uuid(),
    displayName: z.string(),
    /** null once someone has left. */
    email: z.string().nullable(),
    role: z.object({ id: z.uuid(), name: z.string() }),
    status: z.enum(memberStatuses),
    joinedAt: z.iso.datetime(),
    version: z.number().int(),
  })
  .meta({ id: 'Member' });
export type Member = z.infer<typeof memberSchema>;

export const memberListSchema = z
  .object({ data: z.array(memberSchema), nextCursor: z.string().nullable() })
  .meta({ id: 'MemberList' });

export const memberQuerySchema = pageQuerySchema.extend({
  status: z.enum(memberStatuses).default('active'),
  roleId: z.uuid().optional(),
  /** Looks in names and addresses. */
  q: searchTextSchema.optional(),
  sort: z.enum(['name', '-joinedAt']).default('name'),
});
export type MemberQuery = z.infer<typeof memberQuerySchema>;

export const updateMemberSchema = z.strictObject({ status: z.enum(['active', 'suspended']) });
