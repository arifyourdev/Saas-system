import { taskPriorities } from '@saas/contracts';
import { z } from 'zod';

import { taskKeyPattern } from './suggestion.js';

/** What the model may ask for. Projects and tasks are named by key, because IDs only cost tokens. */
const projectKey = z.string().trim().min(1).max(20);
const words = z.string().trim().min(1).max(200);
const date = z.iso.date();

export const listProjectsInput = z.strictObject({ words: words.nullish() });
export const getProjectInput = z.strictObject({ project: projectKey });
export const searchTasksInput = z.strictObject({
  project: projectKey.nullish(),
  words: words.nullish(),
  /** Finished and cancelled tasks are left out unless asked for. */
  state: z.enum(['open', 'closed', 'any']).nullish(),
  /** `me`, `none`, an ID or a name. */
  assignee: z.string().trim().min(1).max(100).nullish(),
  priority: z.enum(taskPriorities).nullish(),
  dueFrom: date.nullish(),
  dueTo: date.nullish(),
  blocked: z.boolean().nullish(),
  limit: z.number().int().min(1).max(50).nullish(),
});
export const getTaskInput = z.strictObject({
  task: z.string().trim().toUpperCase().regex(taskKeyPattern, 'Use a key such as WEB-42'),
});
export const knowledgeScopeInput = z.strictObject({ project: projectKey.nullish() });
export const knowledgeSourcesInput = z.strictObject({
  sources: z
    .array(z.strictObject({ type: z.enum(['project', 'task', 'comment', 'attachment']), id: z.uuid() }))
    .max(100),
});
export const projectFactsInput = z.strictObject({ days: z.number().int().min(1).max(90).default(14) });

export type ListProjects = z.infer<typeof listProjectsInput>;
export type SearchTasks = z.infer<typeof searchTasksInput>;
export type KnowledgeSource = z.infer<typeof knowledgeSourcesInput>['sources'][number];
