import type { TaskActivity } from '@saas/contracts';

import { formatDay } from '@/lib/format';
import { priorityNames } from './bits';

/** A part of a sentence: words, or someone or something that is known only by its ID. */
export type Part = string | { person: string } | { label: string } | { milestone: string } | { task: string };

const known = (name: string) =>
  (priorityNames as Partial<Record<string, string>>)[name]?.toLowerCase() ?? name;
const text = (value: unknown): string =>
  typeof value === 'string' || typeof value === 'number' ? String(value) : '';
const day = (value: unknown): string => formatDay(text(value));

/** What happened, as the rest of a sentence that starts with who did it. Unknown actions of a newer server still say something. */
export function describeActivity({ action, changes }: Pick<TaskActivity, 'action' | 'changes'>): Part[][] {
  switch (action) {
    case 'task.created':
      return [['created this task']];
    case 'task.deleted':
      return [['deleted this task']];
    case 'task.label_added':
      return [['added the label ', { label: text(changes['labelId']) }]];
    case 'task.label_removed':
      return [['removed the label ', { label: text(changes['labelId']) }]];
    case 'task.blocker_added':
      return [['made this wait for ', { task: text(changes['taskId']) }]];
    case 'task.blocker_removed':
      return [['no longer lets this wait for ', { task: text(changes['taskId']) }]];
    case 'attachment.removed':
      return [[`deleted the file ${text(changes['fileName'])}`]];
    case 'attachment.infected':
      return [[`refused the file ${text(changes['fileName'])}, because it may contain a virus`]];
    case 'task.updated':
      return Object.entries(changes).map(([field, change]) => {
        const [before, after] = Array.isArray(change) ? change : [null, null];
        return describeChange(field, before, after);
      });
    default:
      return [[`did something new here (${action})`]];
  }
}

function describeChange(field: string, before: unknown, after: unknown): Part[] {
  switch (field) {
    case 'status':
      return [`moved this from ${text(before)} to ${text(after)}`];
    case 'title':
      return [`changed the title from “${text(before)}”`];
    case 'description':
      return ['changed the description'];
    case 'priority':
      return [`set the priority to ${known(text(after))}`];
    case 'assigneeUserId':
      return after
        ? ['assigned this to ', { person: text(after) }]
        : ['took this from ', { person: text(before) }];
    case 'milestoneId':
      return after ? ['set the milestone to ', { milestone: text(after) }] : ['removed the milestone'];
    case 'estimate':
      return [after === null ? 'removed the estimate' : `set the estimate to ${text(after)}`];
    case 'dueDate':
      return [after === null ? 'removed the due date' : `set the due date to ${day(after)}`];
    case 'startDate':
      return [after === null ? 'removed the start date' : `set the start date to ${day(after)}`];
    default:
      return [`changed the ${field}`];
  }
}
