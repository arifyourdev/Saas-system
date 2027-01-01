import { z } from 'zod';

import { memberStatuses } from './members.js';
import { pageQuerySchema, searchTextSchema } from './pagination.js';
import { projectPermissions } from './permissions.js';
import { optionalText, text } from './text.js';

export const projectStatuses = ['planned', 'active', 'paused', 'completed', 'cancelled'] as const;
export const projectVisibilities = ['org', 'private'] as const;

export const personSchema = z.object({ userId: z.uuid(), displayName: z.string() }).meta({ id: 'Person' });
export type Person = z.infer<typeof personSchema>;

const date = z.iso.date();
const name = text(120);
const description = optionalText(20_000);
/** Starts every task number, as in WEB-42. */
export const projectKeySchema = z
  .string()
  .regex(/^[A-Z][A-Z0-9]{1,9}$/, 'Use 2 to 10 capital letters and digits, starting with a letter');

export const projectSchema = z
  .object({
    id: z.uuid(),
    key: z.string(),
    name: z.string(),
    status: z.enum(projectStatuses),
    /** org: readable by everyone who may read open projects. private: only by those with a role in it. */
    visibility: z.enum(projectVisibilities),
    lead: personSchema.nullable(),
    startDate: date.nullable(),
    dueDate: date.nullable(),
    /** An archived project can be read but not worked on. */
    archivedAt: z.iso.datetime().nullable(),
    createdAt: z.iso.datetime(),
    version: z.number().int(),
  })
  .meta({ id: 'Project' });
export type Project = z.infer<typeof projectSchema>;

export const projectDetailSchema = projectSchema
  .extend({
    description: z.string(),
    /** Open includes everything not yet done or cancelled. */
    tasks: z.object({ open: z.number().int(), closed: z.number().int() }),
    /** What you may do here. For showing or hiding buttons; the API checks again. */
    permissions: z.array(z.enum(projectPermissions)),
  })
  .meta({ id: 'ProjectDetail' });
export type ProjectDetail = z.infer<typeof projectDetailSchema>;

export const projectListSchema = z
  .object({ data: z.array(projectSchema), nextCursor: z.string().nullable() })
  .meta({ id: 'ProjectList' });

export const projectQuerySchema = pageQuerySchema.extend({
  status: z.enum(projectStatuses).optional(),
  archived: z.stringbool().default(false),
  /** Only projects you have a role in, yourself or through a team. */
  mine: z.stringbool().default(false),
  /** Looks in names and keys. */
  q: searchTextSchema.optional(),
  sort: z.enum(['name', '-createdAt']).default('name'),
});
export type ProjectQuery = z.infer<typeof projectQuerySchema>;

export const createProjectSchema = z.strictObject({
  name,
  /** Made from the name when left out. Cannot be changed later, because people quote it. */
  key: projectKeySchema.optional(),
  description: description.default(''),
  visibility: z.enum(projectVisibilities).default('org'),
  status: z.enum(projectStatuses).default('active'),
  startDate: date.nullable().default(null),
  dueDate: date.nullable().default(null),
});
export type CreateProject = z.infer<typeof createProjectSchema>;

export const updateProjectSchema = z.strictObject({
  name: name.optional(),
  description: description.optional(),
  visibility: z.enum(projectVisibilities).optional(),
  status: z.enum(projectStatuses).optional(),
  leadUserId: z.uuid().nullable().optional(),
  startDate: date.nullable().optional(),
  dueDate: date.nullable().optional(),
  archived: z.boolean().optional(),
});
export type UpdateProject = z.infer<typeof updateProjectSchema>;

const roleRef = z.object({ id: z.uuid(), name: z.string() });
export const projectMemberSchema = personSchema
  .extend({ status: z.enum(memberStatuses), role: roleRef })
  .meta({ id: 'ProjectMember' });
export type ProjectMember = z.infer<typeof projectMemberSchema>;
export const projectMemberListSchema = z
  .object({ data: z.array(projectMemberSchema), nextCursor: z.string().nullable() })
  .meta({ id: 'ProjectMemberList' });

export const projectTeamSchema = z
  .object({ teamId: z.uuid(), name: z.string(), role: roleRef })
  .meta({ id: 'ProjectTeam' });
export type ProjectTeam = z.infer<typeof projectTeamSchema>;
export const projectTeamListSchema = z
  .object({ data: z.array(projectTeamSchema), nextCursor: z.string().nullable() })
  .meta({ id: 'ProjectTeamList' });

/** The role must be one for projects. */
export const setProjectRoleSchema = z.strictObject({ roleId: z.uuid() });

export const milestoneSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    description: z.string(),
    dueDate: date.nullable(),
    completedAt: z.iso.datetime().nullable(),
    tasks: z.object({ open: z.number().int(), closed: z.number().int() }),
    version: z.number().int(),
  })
  .meta({ id: 'Milestone' });
export type Milestone = z.infer<typeof milestoneSchema>;
export const milestoneListSchema = z
  .object({ data: z.array(milestoneSchema), nextCursor: z.string().nullable() })
  .meta({ id: 'MilestoneList' });

const milestoneText = optionalText(5_000);
export const createMilestoneSchema = z.strictObject({
  name,
  description: milestoneText.default(''),
  dueDate: date.nullable().default(null),
});
export type CreateMilestone = z.infer<typeof createMilestoneSchema>;
export const updateMilestoneSchema = z.strictObject({
  name: name.optional(),
  description: milestoneText.optional(),
  dueDate: date.nullable().optional(),
  completed: z.boolean().optional(),
});
export type UpdateMilestone = z.infer<typeof updateMilestoneSchema>;
