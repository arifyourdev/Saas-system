import { z } from 'zod';

import { pageQuerySchema } from './pagination.js';
import { personSchema } from './projects.js';
import { text } from './text.js';

/** In order of urgency. The database stores the position. */
export const taskPriorities = ['none', 'low', 'medium', 'high', 'urgent'] as const;
export type TaskPriority = (typeof taskPriorities)[number];
/** Teams name their columns freely. The category tells the system what one means. */
export const statusCategories = ['backlog', 'todo', 'in_progress', 'done', 'cancelled'] as const;
export type StatusCategory = (typeof statusCategories)[number];

const date = z.iso.date();
const color = z
  .string()
  .regex(/^#[0-9a-f]{6}$/i, 'Use a color such as #1f6feb')
  .toLowerCase();

export const labelSchema = z
  .object({ id: z.uuid(), name: z.string(), color: z.string() })
  .meta({ id: 'Label' });
export type Label = z.infer<typeof labelSchema>;
export const labelListSchema = z
  .object({ data: z.array(labelSchema), nextCursor: z.string().nullable() })
  .meta({ id: 'LabelList' });
export const setLabelSchema = z.strictObject({ name: text(50), color });
export type SetLabel = z.infer<typeof setLabelSchema>;

export const workflowStatusSchema = z
  .object({
    id: z.uuid(),
    name: z.string(),
    category: z.enum(statusCategories),
    /** How many tasks the team wants here at most. A signal on the board, not a barrier. */
    wipLimit: z.number().int().nullable(),
  })
  .meta({ id: 'WorkflowStatus' });
export type WorkflowStatus = z.infer<typeof workflowStatusSchema>;
export const workflowSchema = z.object({ data: z.array(workflowStatusSchema) }).meta({ id: 'Workflow' });
export const setStatusSchema = z.strictObject({
  name: text(40),
  category: z.enum(statusCategories),
  wipLimit: z.number().int().min(1).max(1_000).nullable().default(null),
});
export type SetStatus = z.infer<typeof setStatusSchema>;
/** Every status of the project, in the new order. */
export const orderStatusesSchema = z.strictObject({ statusIds: z.array(z.uuid()).min(1).max(30) });
export const deleteStatusQuerySchema = z.strictObject({
  /** Where its tasks go. Needed only if it has any. */
  moveTo: z.uuid().optional(),
});

export const taskSchema = z
  .object({
    id: z.uuid(),
    projectId: z.uuid(),
    /** Such as WEB-42. What people say and write. */
    key: z.string(),
    parentId: z.uuid().nullable(),
    title: z.string(),
    status: workflowStatusSchema.pick({ id: true, name: true, category: true }),
    priority: z.enum(taskPriorities),
    assignee: personSchema.nullable(),
    milestoneId: z.uuid().nullable(),
    labelIds: z.array(z.uuid()),
    estimate: z.number().nullable(),
    startDate: date.nullable(),
    dueDate: date.nullable(),
    completedAt: z.iso.datetime().nullable(),
    subtasks: z.object({ total: z.number().int(), closed: z.number().int() }),
    /** Unfinished tasks that must come first, among those you can see. */
    openBlockers: z.number().int(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
    version: z.number().int(),
  })
  .meta({ id: 'Task' });
export type Task = z.infer<typeof taskSchema>;

const linkedTask = z.object({ id: z.uuid(), key: z.string(), title: z.string(), closed: z.boolean() });
export type LinkedTask = z.infer<typeof linkedTask>;
export const taskDetailSchema = taskSchema
  .extend({
    /** Markdown, as written. Whoever displays it must make it safe. */
    description: z.string(),
    createdBy: personSchema,
    /** Tasks in projects hidden from you are left out. */
    blockedBy: z.array(linkedTask),
    blocks: z.array(linkedTask),
    watching: z.boolean(),
  })
  .meta({ id: 'TaskDetail' });
export type TaskDetail = z.infer<typeof taskDetailSchema>;

export const taskListSchema = z
  .object({ data: z.array(taskSchema), nextCursor: z.string().nullable() })
  .meta({ id: 'TaskList' });

export const taskSorts = ['-createdAt', '-updatedAt', 'dueDate', '-priority', 'board'] as const;
const narrowed = {
  /** A person, `me` or `none`. */
  assignee: z.union([z.uuid(), z.enum(['me', 'none'])]).optional(),
  priority: z.enum(taskPriorities).optional(),
  labelId: z.uuid().optional(),
  /** A milestone or `none`. */
  milestoneId: z.union([z.uuid(), z.literal('none')]).optional(),
};
export const taskQuerySchema = pageQuerySchema
  .extend({
    projectId: z.uuid().optional(),
    statusId: z.uuid().optional(),
    category: z.enum(statusCategories).optional(),
    closed: z.stringbool().optional(),
    ...narrowed,
    createdBy: z.union([z.uuid(), z.literal('me')]).optional(),
    /** The subtasks of one task, or `none` to leave subtasks out. */
    parentId: z.union([z.uuid(), z.literal('none')]).optional(),
    dueFrom: date.optional(),
    dueTo: date.optional(),
    /**
     * Words in titles and descriptions, "exact phrases" and -excluded words, or a key such as WEB-42. The best
     * matches come first, on one page.
     */
    q: text(200).optional(),
    /**
     * `dueDate` lists only tasks that have one, and over all projects only open ones: it needs closed=false, projectId or
     * the assignee. `board` needs statusId; `-updatedAt` and `-priority` need projectId.
     */
    sort: z.enum(taskSorts).default('-createdAt'),
  })
  .superRefine(({ sort, projectId, statusId, closed, assignee, q, cursor }, context) => {
    const needs = (path: string, message: string) => {
      context.addIssue({ code: 'custom', path: [path], message });
    };
    if (sort === 'board' && !statusId) needs('statusId', 'Needed for this sort order');
    if ((sort === '-updatedAt' || sort === '-priority') && !projectId)
      needs('projectId', 'Needed for this sort order');
    const ofOnePerson = assignee !== undefined && assignee !== 'none';
    if (sort === 'dueDate' && closed !== false && !projectId && !ofOnePerson)
      needs('closed', 'Sorting all projects by due date needs closed=false');
    if (q !== undefined && sort !== '-createdAt') needs('sort', 'A search is sorted by relevance');
    if (q !== undefined && cursor !== undefined) needs('cursor', 'A search has one page');
  });
export type TaskQuery = z.infer<typeof taskQuerySchema>;

const title = text(300);
const description = z.string().max(50_000);
const estimate = z.number().min(0).max(9_999.99).multipleOf(0.01);
export const createTaskSchema = z.strictObject({
  title,
  description: description.default(''),
  /** The first status of the project when left out. */
  statusId: z.uuid().optional(),
  /** Makes this a subtask. A subtask cannot have subtasks. */
  parentId: z.uuid().nullable().default(null),
  priority: z.enum(taskPriorities).default('none'),
  assigneeUserId: z.uuid().nullable().default(null),
  milestoneId: z.uuid().nullable().default(null),
  labelIds: z.array(z.uuid()).max(20).default([]),
  estimate: estimate.nullable().default(null),
  startDate: date.nullable().default(null),
  dueDate: date.nullable().default(null),
});
export type CreateTask = z.infer<typeof createTaskSchema>;

export const updateTaskSchema = z.strictObject({
  title: title.optional(),
  description: description.optional(),
  priority: z.enum(taskPriorities).optional(),
  assigneeUserId: z.uuid().nullable().optional(),
  milestoneId: z.uuid().nullable().optional(),
  estimate: estimate.nullable().optional(),
  startDate: date.nullable().optional(),
  dueDate: date.nullable().optional(),
});
export type UpdateTask = z.infer<typeof updateTaskSchema>;

export const moveTaskSchema = z.strictObject({
  statusId: z.uuid(),
  /** Puts it directly above this task of that column. At the end when left out. */
  beforeTaskId: z.uuid().nullable().default(null),
});
export type MoveTask = z.infer<typeof moveTaskSchema>;

export const boardQuerySchema = z.object({
  ...narrowed,
  /** Tasks for each column. Get more with GET tasks, sorted by board and with the same filters. */
  limit: z.coerce.number().int().min(1).max(100).default(50),
});
export type BoardQuery = z.infer<typeof boardQuerySchema>;
export const boardSchema = z
  .object({
    columns: z.array(
      z.object({
        status: workflowStatusSchema,
        /** How many tasks match the filters. */
        total: z.number().int(),
        tasks: z.array(taskSchema),
        nextCursor: z.string().nullable(),
      }),
    ),
  })
  .meta({ id: 'Board' });
export type Board = z.infer<typeof boardSchema>;

const count = z.number().int();
export const projectSummarySchema = z
  .object({
    tasks: z.object({
      open: count,
      closed: count,
      overdue: count,
      /** Open, and due today or in the next seven days. */
      dueSoon: count,
      unassigned: count,
    }),
    /** From left to right on the board. */
    statuses: z.array(z.object({ status: workflowStatusSchema, total: count })),
    /** Open tasks, the most urgent first. */
    priorities: z.array(z.object({ priority: z.enum(taskPriorities), open: count })),
    /** Those with the most open tasks. */
    people: z.array(z.object({ person: personSchema, open: count, overdue: count })),
    /** The last eight weeks, each ending on the weekday of today, the oldest first. */
    weeks: z.array(z.object({ from: date, to: date, created: count, finished: count })),
  })
  .meta({ id: 'ProjectSummary' });
export type ProjectSummary = z.infer<typeof projectSummarySchema>;

export const taskActivitySchema = z
  .object({
    id: z.uuid(),
    at: z.iso.datetime(),
    /** null when the system did it. */
    actor: personSchema.nullable(),
    actorType: z.enum(['user', 'ai', 'system']),
    action: z.string(),
    /** For each changed field, the value before and after. */
    changes: z.record(z.string(), z.json()),
  })
  .meta({ id: 'TaskActivity' });
export type TaskActivity = z.infer<typeof taskActivitySchema>;
export const taskActivityListSchema = z
  .object({ data: z.array(taskActivitySchema), nextCursor: z.string().nullable() })
  .meta({ id: 'TaskActivityList' });

/** What happened in a whole project. Entries about deleted tasks are left out. */
export const projectActivitySchema = taskActivitySchema
  .extend({ task: z.object({ id: z.uuid(), key: z.string(), title: z.string() }) })
  .meta({ id: 'ProjectActivity' });
export type ProjectActivity = z.infer<typeof projectActivitySchema>;
export const projectActivityListSchema = z
  .object({ data: z.array(projectActivitySchema), nextCursor: z.string().nullable() })
  .meta({ id: 'ProjectActivityList' });
