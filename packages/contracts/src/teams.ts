import { z } from 'zod';

import { memberStatuses } from './members.js';
import { pageQuerySchema, searchTextSchema } from './pagination.js';
import { optionalText, text } from './text.js';

const name = text(80);
const description = optionalText(500);

export const teamSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    description: z.string(),
    memberCount: z.number().int(),
    version: z.number().int(),
  })
  .meta({ id: 'Team' });
export type Team = z.infer<typeof teamSchema>;

export const teamListSchema = z
  .object({ data: z.array(teamSchema), nextCursor: z.string().nullable() })
  .meta({ id: 'TeamList' });
export const teamQuerySchema = pageQuerySchema.extend({
  q: searchTextSchema.optional(),
  /** Only teams with this member. */
  userId: z.uuid().optional(),
});
export type TeamQuery = z.infer<typeof teamQuerySchema>;

export const createTeamSchema = z.strictObject({ name, description: description.default('') });
export const updateTeamSchema = z.strictObject({
  name: name.optional(),
  description: description.optional(),
});

/** Lead is a label for people to see. It gives no permissions. */
export const teamMemberSchema = z
  .object({
    userId: z.uuid(),
    displayName: z.string(),
    status: z.enum(memberStatuses),
    isLead: z.boolean(),
  })
  .meta({ id: 'TeamMember' });
export type TeamMember = z.infer<typeof teamMemberSchema>;

export const teamMemberListSchema = z
  .object({ data: z.array(teamMemberSchema), nextCursor: z.string().nullable() })
  .meta({ id: 'TeamMemberList' });
export const setTeamMemberSchema = z.strictObject({ isLead: z.boolean().default(false) });
