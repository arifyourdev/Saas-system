import { z } from 'zod';

import { personSchema } from './projects.js';
import { createTaskSchema, taskPriorities } from './tasks.js';

/** Ways to use the assistant. */
export const aiFeatures = [
  /** A conversation that can look things up and suggest changes. */
  'chat',
  /** One question about the work of the organization, answered with sources. */
  'search',
  /** Tasks from a description of what is needed. */
  'task_generation',
  /** Milestones and tasks in an order, from a goal. */
  'planning',
  /** Which open tasks matter most, and why. */
  'prioritization',
  /** What is late or will be, and what holds it up. */
  'delay_analysis',
  /** What happened in a project over some days. */
  'progress_report',
  /** Decisions and actions from the notes or transcript of a meeting. */
  'summary',
  /** What to do next, for the person who asks. */
  'next_actions',
] as const;
export type AiFeature = (typeof aiFeatures)[number];

export const runStatuses = [
  'queued',
  'running',
  /** Suggested changes wait for you. */
  'awaiting_approval',
  'succeeded',
  'failed',
  'cancelled',
] as const;
export type RunStatus = (typeof runStatuses)[number];

export const runErrors = [
  /** It needed more steps or credits than one request may use. */
  'limit_reached',
  'timed_out',
  /** The model declined to answer. */
  'refused',
  /** The answer did not pass our checks, twice. */
  'invalid_answer',
  /** The model or the service was out of reach. */
  'unavailable',
  /** You can no longer use the assistant here. */
  'access_lost',
  /** Too long to go on. Start a new conversation. */
  'conversation_full',
  'internal',
] as const;
export type RunError = (typeof runErrors)[number];

const text = (max: number) => z.string().trim().min(1).max(max);
const inProject = { projectId: z.uuid() };
export const startRunSchema = z
  .discriminatedUnion('feature', [
    z.strictObject({
      feature: z.literal('chat'),
      /** Goes on with one of your conversations. Starts a new one when left out. */
      conversationId: z.uuid().optional(),
      projectId: z.uuid().optional(),
      text: text(20_000),
    }),
    z.strictObject({ feature: z.literal('search'), projectId: z.uuid().optional(), text: text(1_000) }),
    z.strictObject({ feature: z.literal('task_generation'), ...inProject, text: text(40_000) }),
    z.strictObject({ feature: z.literal('planning'), ...inProject, text: text(40_000) }),
    z.strictObject({ feature: z.literal('prioritization'), ...inProject }),
    z.strictObject({ feature: z.literal('delay_analysis'), ...inProject }),
    z.strictObject({
      feature: z.literal('progress_report'),
      ...inProject,
      /** How many days back. */
      days: z.number().int().min(1).max(90).default(7),
    }),
    z.strictObject({ feature: z.literal('summary'), projectId: z.uuid().optional(), text: text(150_000) }),
    z.strictObject({ feature: z.literal('next_actions') }),
  ])
  .meta({ id: 'StartRun' });
export type StartRun = z.infer<typeof startRunSchema>;

export const startedRunSchema = z
  .object({ id: z.uuid(), conversationId: z.uuid() })
  .meta({ id: 'StartedRun' });
export type StartedRun = z.infer<typeof startedRunSchema>;

export const aiSourceSchema = z.object({
  type: z.enum(['project', 'task', 'comment', 'attachment']),
  id: z.uuid(),
  projectId: z.uuid(),
  /** The task that a comment or file belongs to, or the task itself. */
  taskId: z.uuid().nullable(),
  /** Such as WEB-42 Checkout fails. */
  title: z.string(),
  /** The words that the answer rests on. */
  quote: z.string(),
});
export type AiSource = z.infer<typeof aiSourceSchema>;

export const runSchema = z
  .object({
    id: z.uuid(),
    feature: z.enum(aiFeatures),
    status: z.enum(runStatuses),
    projectId: z.uuid().nullable(),
    /** What was asked. Empty for features that need no text. */
    question: z.string(),
    /** What it did so far, the oldest first. */
    steps: z.array(
      z.object({
        /** null for a call of the model. */
        tool: z.string().nullable(),
        outcome: z.enum(['ok', 'denied', 'invalid', 'error']),
      }),
    ),
    /** The answer as far as it is written, while the run goes on. Markdown, not checked yet. */
    draft: z.string(),
    /** Markdown in which `[1]` refers to the first source. Written by a model, so show it safely. */
    answer: z.object({ text: z.string(), sources: z.array(aiSourceSchema) }).nullable(),
    /** Suggested changes, in the order in which they were made. */
    proposalIds: z.array(z.uuid()),
    error: z.enum(runErrors).nullable(),
    /** Used so far. */
    credits: z.number().int(),
    createdAt: z.iso.datetime(),
    finishedAt: z.iso.datetime().nullable(),
  })
  .meta({ id: 'AiRun' });
export type AiRun = z.infer<typeof runSchema>;

export const conversationSchema = z
  .object({
    id: z.uuid(),
    title: z.string(),
    projectId: z.uuid().nullable(),
    createdAt: z.iso.datetime(),
    updatedAt: z.iso.datetime(),
  })
  .meta({ id: 'Conversation' });
export type Conversation = z.infer<typeof conversationSchema>;
export const conversationListSchema = z
  .object({ data: z.array(conversationSchema), nextCursor: z.string().nullable() })
  .meta({ id: 'ConversationList' });
/** With its runs, the oldest first. */
export const conversationDetailSchema = conversationSchema
  .extend({ runs: z.array(runSchema) })
  .meta({ id: 'ConversationDetail' });
export type ConversationDetail = z.infer<typeof conversationDetailSchema>;

/** Points at something else in the same proposal, or at something that exists already. */
const link = z.union([z.strictObject({ ref: z.string().min(1).max(40) }), z.strictObject({ id: z.uuid() })]);
export type ChangeLink = z.infer<typeof link>;
const ref = z.string().regex(/^[\w-]{1,40}$/, 'Use letters, digits, hyphens and underscores');
const { title, description, priority, assigneeUserId, estimate, startDate, dueDate } = createTaskSchema.shape;
const milestoneName = z.string().trim().min(1).max(120);

export const createMilestoneChange = z.strictObject({
  type: z.literal('create_milestone'),
  ref,
  name: milestoneName,
  description: z.string().trim().max(5_000).default(''),
  dueDate,
});
export const createTaskChange = z.strictObject({
  type: z.literal('create_task'),
  ref,
  ...{ title, description, priority, assigneeUserId, estimate, startDate, dueDate },
  milestone: link.nullable().default(null),
  /** Makes it a subtask. */
  parent: link.nullable().default(null),
  /** Tasks that must be finished first. */
  after: z.array(link).max(20).default([]),
});
export const updateTaskChange = z.strictObject({
  type: z.literal('update_task'),
  taskId: z.uuid(),
  /** The version that the suggestion was based on. If the task has changed since, it is not touched. */
  version: z.number().int(),
  set: z
    .strictObject({
      priority: z.enum(taskPriorities).optional(),
      startDate: z.iso.date().nullable().optional(),
      dueDate: z.iso.date().nullable().optional(),
      assigneeUserId: z.uuid().nullable().optional(),
      estimate: estimate.unwrap().optional(),
    })
    .refine((set) => Object.keys(set).length > 0, 'Nothing would change'),
  reason: z.string().trim().max(500).default(''),
});
export const changeSchema = z.discriminatedUnion('type', [
  createMilestoneChange,
  createTaskChange,
  updateTaskChange,
]);
export type Change = z.infer<typeof changeSchema>;
export const maxChanges = 100;
export const changesSchema = z.array(changeSchema).min(1).max(maxChanges);

const affectedTask = z.object({ id: z.uuid(), key: z.string(), title: z.string() });
export const proposalStatuses = ['pending', 'applied', 'rejected', 'expired'] as const;
export const proposalSchema = z
  .object({
    id: z.uuid(),
    runId: z.uuid(),
    projectId: z.uuid(),
    status: z.enum(proposalStatuses),
    summary: z.string(),
    /** Suggested, not done. Nothing here changes until you accept it. */
    changes: z.array(changeSchema),
    /** The existing tasks that the changes mention, as they are now. */
    tasks: z.array(
      affectedTask.extend({
        priority: z.enum(taskPriorities),
        startDate: z.iso.date().nullable(),
        dueDate: z.iso.date().nullable(),
        assignee: personSchema.nullable(),
        estimate: z.number().nullable(),
        version: z.number().int(),
      }),
    ),
    milestones: z.array(z.object({ id: z.uuid(), name: z.string() })),
    people: z.array(personSchema),
    /** What was done, once accepted. */
    outcome: z.object({ created: z.array(affectedTask), updated: z.array(affectedTask) }).nullable(),
    createdAt: z.iso.datetime(),
    expiresAt: z.iso.datetime(),
  })
  .meta({ id: 'Proposal' });
export type Proposal = z.infer<typeof proposalSchema>;

/** The changes to make: all that were suggested, some of them, or an edited version. */
export const acceptProposalSchema = z.strictObject({ changes: changesSchema }).meta({ id: 'AcceptProposal' });
export type AcceptProposal = z.infer<typeof acceptProposalSchema>;

/** A note that the assistant reads before every answer in this organization. */
export const aiPreferenceSchema = z
  .object({ id: z.uuid(), content: z.string(), createdAt: z.iso.datetime() })
  .meta({ id: 'AiPreference' });
export type AiPreference = z.infer<typeof aiPreferenceSchema>;
export const aiPreferenceListSchema = z
  .object({ data: z.array(aiPreferenceSchema) })
  .meta({ id: 'AiPreferenceList' });

export const setAiPreferenceSchema = z.strictObject({ content: text(500) });
export type SetAiPreference = z.infer<typeof setAiPreferenceSchema>;

export const assistantSchema = z
  .object({
    /** Whether this installation has an assistant. */
    available: z.boolean(),
    /** Whether the organization has it turned on. */
    enabled: z.boolean(),
    credits: z.object({
      /** For the whole organization and month. null means no limit. */
      limit: z.number().int().nullable(),
      used: z.number().int(),
      /** For you, if the organization limits each person. */
      memberLimit: z.number().int().nullable(),
      usedByYou: z.number().int(),
      /** The first day of the next month. */
      renewsOn: z.iso.date(),
    }),
  })
  .meta({ id: 'Assistant' });
export type Assistant = z.infer<typeof assistantSchema>;

const usage = { runs: z.number().int(), credits: z.number().int() };
export const aiUsageSchema = z
  .object({
    month: z.iso.date(),
    people: z.array(z.object({ person: personSchema, ...usage })),
    features: z.array(z.object({ feature: z.enum(aiFeatures), ...usage })),
  })
  .meta({ id: 'AiUsage' });
export type AiUsage = z.infer<typeof aiUsageSchema>;
