import type { Change, ChangeLink } from '@saas/contracts';

import type { FieldError } from '../../../platform/errors/app-error.js';

type NewTask = Extract<Change, { type: 'create_task' }>;

const refIn = (link: ChangeLink | null): string | null => (link && 'ref' in link ? link.ref : null);

/**
 * What is wrong with a set of changes before anything is read from the database: names used twice, links to
 * nothing, subtasks of subtasks, tasks that wait for each other, and dates in the wrong order.
 */
export function problemsIn(changes: readonly Change[]): FieldError[] {
  const problems: FieldError[] = [];
  const milestones = new Set<string>();
  const tasks = new Map<string, NewTask>();
  const updated = new Set<string>();
  changes.forEach((change, index) => {
    const wrong = (field: string, message: string) => problems.push({ path: `${index}.${field}`, message });
    if (change.type === 'update_task') {
      if (updated.has(change.taskId)) wrong('taskId', 'This task is changed twice');
      updated.add(change.taskId);
    } else {
      if (milestones.has(change.ref) || tasks.has(change.ref)) wrong('ref', `"${change.ref}" is used twice`);
      if (change.type === 'create_milestone') milestones.add(change.ref);
      else tasks.set(change.ref, change);
    }
    const dates = change.type === 'update_task' ? change.set : change;
    if ('startDate' in dates && dates.startDate && dates.dueDate && dates.startDate > dates.dueDate) {
      wrong('dueDate', 'The due date is before the start date');
    }
  });

  changes.forEach((change, index) => {
    if (change.type !== 'create_task') return;
    const wrong = (field: string, message: string) => problems.push({ path: `${index}.${field}`, message });
    const milestone = refIn(change.milestone);
    if (milestone !== null && !milestones.has(milestone))
      wrong('milestone', `No milestone "${milestone}" here`);
    const parent = refIn(change.parent);
    if (parent !== null) {
      const found = tasks.get(parent);
      if (!found || parent === change.ref) wrong('parent', `No other task "${parent}" here`);
      else if (found.parent) wrong('parent', 'A subtask cannot have subtasks');
    }
    for (const link of change.after) {
      const before = refIn(link);
      if (before !== null && !tasks.has(before)) wrong('after', `No task "${before}" here`);
    }
    if (waitsForItself(change, tasks)) wrong('after', 'These tasks would wait for each other');
  });
  return problems;
}

function waitsForItself(task: NewTask, tasks: ReadonlyMap<string, NewTask>): boolean {
  const seen = new Set<string>();
  const next = [...task.after];
  for (let link = next.pop(); link; link = next.pop()) {
    const ref = refIn(link);
    if (ref === task.ref) return true;
    if (ref === null || seen.has(ref)) continue;
    seen.add(ref);
    next.push(...(tasks.get(ref)?.after ?? []));
  }
  return false;
}

/** Milestones first, then tasks, then their subtasks, so that everything exists before something refers to it. */
export function inOrder(changes: readonly Change[]): { change: Change; index: number }[] {
  const rank = (change: Change): number =>
    change.type === 'create_milestone' ? 0 : change.type === 'create_task' && refIn(change.parent) ? 2 : 1;
  return changes.map((change, index) => ({ change, index })).sort((a, b) => rank(a.change) - rank(b.change));
}
