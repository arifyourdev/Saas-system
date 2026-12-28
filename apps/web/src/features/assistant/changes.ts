import type { Change, ChangeLink, Proposal } from '@saas/contracts';

export type NewMilestone = Extract<Change, { type: 'create_milestone' }>;
export type NewTask = Extract<Change, { type: 'create_task' }>;
export type TaskUpdate = Extract<Change, { type: 'update_task' }>;

/** Tells the changes of one proposal apart. */
export const nameOf = (change: Change): string =>
  change.type === 'update_task' ? change.taskId : change.ref;

/**
 * The changes to make: without those that were left out, and without links to them. A subtask whose parent is left out
 * becomes a task of its own.
 */
export function chosenOf(changes: Change[], leftOut: ReadonlySet<string>): Change[] {
  const there = (link: ChangeLink | null) => link !== null && !('ref' in link && leftOut.has(link.ref));
  return changes
    .filter((change) => !leftOut.has(nameOf(change)))
    .map((change) =>
      change.type === 'create_task'
        ? {
            ...change,
            milestone: there(change.milestone) ? change.milestone : null,
            parent: there(change.parent) ? change.parent : null,
            after: change.after.filter(there),
          }
        : change,
    );
}

export interface Group {
  /** A new milestone, the name of one that exists, or null for tasks without one. */
  milestone: NewMilestone | string | null;
  /** Subtasks follow their parent. */
  tasks: { task: NewTask; isSubtask: boolean }[];
}

/** New tasks under the milestones that they belong to, in the order in which they were suggested. */
export function groupsOf(changes: Change[], milestones: Proposal['milestones']): Group[] {
  const tasks = changes.filter((change) => change.type === 'create_task');
  const isNew = (link: ChangeLink | null) => link !== null && 'ref' in link;
  const withSubtasks = (task: NewTask) => [
    { task, isSubtask: !isNew(task.parent) && task.parent !== null },
    ...tasks
      .filter(({ parent }) => parent && 'ref' in parent && parent.ref === task.ref)
      .map((subtask) => ({ task: subtask, isSubtask: true })),
  ];
  const inMilestone = (belongs: (link: ChangeLink | null) => boolean) =>
    tasks.filter(({ parent, milestone }) => !isNew(parent) && belongs(milestone)).flatMap(withSubtasks);

  const groups: Group[] = [
    ...changes
      .filter((change) => change.type === 'create_milestone')
      .map((milestone) => ({
        milestone,
        tasks: inMilestone((link) => link !== null && 'ref' in link && link.ref === milestone.ref),
      })),
    ...milestones.map(({ id, name }) => ({
      milestone: name,
      tasks: inMilestone((link) => link !== null && 'id' in link && link.id === id),
    })),
    {
      milestone: null,
      // Also those whose milestone was deleted since.
      tasks: inMilestone(
        (link) => link === null || ('id' in link && !milestones.some(({ id }) => id === link.id)),
      ),
    },
  ];
  return groups.filter(
    ({ milestone, tasks: list }) => list.length > 0 || (milestone !== null && typeof milestone === 'object'),
  );
}

/** "Add 2 milestones and 5 tasks", for the button that does it. */
export function describeChanges(changes: Change[]): string {
  const count = (type: Change['type']) => changes.filter((change) => change.type === type).length;
  const some = (number: number, one: string) =>
    number === 0 ? [] : [`${number} ${number === 1 ? one : `${one}s`}`];
  const added = [...some(count('create_milestone'), 'milestone'), ...some(count('create_task'), 'task')].join(
    ' and ',
  );
  const updated = some(count('update_task'), 'task').join('');
  return [added && `add ${added}`, updated && `change ${updated}`]
    .filter(Boolean)
    .join(', ')
    .replace(/^./, (letter) => letter.toUpperCase());
}
