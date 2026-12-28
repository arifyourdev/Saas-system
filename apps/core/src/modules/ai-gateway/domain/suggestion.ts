import { taskPriorities } from '@saas/contracts';
import { z } from 'zod';

/**
 * What the model sends when it suggests changes. It speaks of tasks by key, such as WEB-42, and of new things by a
 * name that it makes up, such as "setup". The core turns both into IDs.
 */
const date = z.iso.date().nullable();
const priority = z.enum(taskPriorities);
const newMilestone = z.strictObject({
  ref: z.string(),
  name: z.string(),
  description: z.string(),
  dueDate: date,
});
const newTask = z.strictObject({
  ref: z.string(),
  title: z.string(),
  description: z.string(),
  priority,
  estimate: z.number().nullable(),
  startDate: date,
  dueDate: date,
  assigneeId: z.uuid().nullable(),
  /** The ref of a new milestone or the ID of an existing one. */
  milestone: z.string().nullable(),
  /** The ref of a new task or the key of an existing one, which makes this a subtask. */
  parent: z.string().nullable(),
  after: z.array(z.string()),
});
/** null leaves the field as it is. */
const update = z.strictObject({
  task: z.string(),
  priority: priority.nullable(),
  startDate: date,
  dueDate: date,
  assigneeId: z.uuid().nullable(),
  estimate: z.number().nullable(),
  reason: z.string(),
});
const about = {
  /** The tool call, so that a repeated one does not make another proposal. */
  callId: z.string().min(1).max(100),
  /** The key of the project, such as WEB. */
  project: z.string().max(20),
  summary: z.string().trim().min(1).max(1_000),
};

export const suggestedTasksSchema = z.strictObject({ ...about, tasks: z.array(newTask).min(1).max(100) });
export const suggestedPlanSchema = suggestedTasksSchema.extend({ milestones: z.array(newMilestone).max(30) });
export const suggestedUpdatesSchema = z.strictObject({ ...about, updates: z.array(update).min(1).max(100) });

export type Suggestion = z.infer<typeof suggestedTasksSchema> &
  Partial<Pick<z.infer<typeof suggestedPlanSchema>, 'milestones'>>;
export type SuggestedUpdates = z.infer<typeof suggestedUpdatesSchema>;

export const taskKeyPattern = /^([A-Z][A-Z0-9]{1,9})-(\d{1,9})$/;
