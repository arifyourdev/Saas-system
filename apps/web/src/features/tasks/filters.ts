import { statusCategories, taskPriorities } from '@saas/contracts';
import { z } from 'zod';

const shape = {
  q: z.string().trim().min(1).max(200),
  state: z.enum(['open', 'closed', 'all']),
  projectId: z.uuid(),
  statusId: z.uuid(),
  category: z.enum(statusCategories),
  assignee: z.union([z.uuid(), z.enum(['me', 'none'])]),
  priority: z.enum(taskPriorities),
  labelId: z.uuid(),
  milestoneId: z.union([z.uuid(), z.literal('none')]),
  due: z.enum(['overdue', 'week']),
  sort: z.enum(['newest', 'due']),
};
type Shape = typeof shape;
export type TaskFilters = { [Name in keyof Shape]?: z.output<Shape[Name]> };
const names = Object.keys(shape) as (keyof Shape)[];

/** Filters are part of the address, so that a filtered list can be shared and bookmarked. What makes no sense is left out. */
export function readFilters(params: Pick<URLSearchParams, 'get'>): TaskFilters {
  const found = names.flatMap((name) => {
    const result = shape[name].safeParse(params.get(name) ?? undefined);
    return result.success ? [[name, result.data]] : [];
  });
  return Object.fromEntries(found) as TaskFilters;
}

/** The address with these filters changed. Null or undefined removes one, and everything else in the address stays. */
export function withFilters(
  params: URLSearchParams,
  change: { [Name in keyof TaskFilters]: TaskFilters[Name] | null },
): string {
  const next = new URLSearchParams(params);
  for (const [name, value] of Object.entries(change)) {
    if (!value) next.delete(name);
    else next.set(name, value);
  }
  return next.size === 0 ? '' : `?${next.toString()}`;
}

/** What the board can filter by. */
export function toBoardQuery({ assignee, priority, labelId, milestoneId }: TaskFilters) {
  return { assignee, priority, labelId, milestoneId };
}

const addDays = (day: string, days: number): string =>
  new Date(Date.parse(`${day}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

type DueGroup = 'overdue' | 'today' | 'week' | 'later';

/** Splits a list that is sorted by due date by how pressing it is. Groups without a task are left out. */
export function groupByDue<T extends { dueDate: string | null }>(
  tasks: T[],
  today: string,
): { group: DueGroup; tasks: T[] }[] {
  const week = addDays(today, 7);
  const groupOf = ({ dueDate }: T): DueGroup =>
    dueDate === null || dueDate > week
      ? 'later'
      : dueDate < today
        ? 'overdue'
        : dueDate === today
          ? 'today'
          : 'week';
  return (['overdue', 'today', 'week', 'later'] as const).flatMap((group) => {
    const found = tasks.filter((task) => groupOf(task) === group);
    return found.length === 0 ? [] : [{ group, tasks: found }];
  });
}

/** Over all projects the server sorts only open tasks by due date. The rest may be many years of finished work. */
export const onlyOpen = ({ q, sort, due, projectId, assignee = 'none' }: TaskFilters): boolean =>
  q === undefined && (sort === 'due' || due !== undefined) && !projectId && assignee === 'none';

export function toTaskQuery(filters: TaskFilters, today: string) {
  const { q, state = 'open', projectId, statusId, category, due, sort = 'newest' } = filters;
  return {
    ...toBoardQuery(filters),
    q,
    projectId,
    statusId,
    category,
    // Only what is still open can be overdue.
    closed:
      due === 'overdue' || onlyOpen(filters)
        ? 'false'
        : state === 'all'
          ? undefined
          : state === 'closed'
            ? 'true'
            : 'false',
    dueFrom: due === 'week' ? today : undefined,
    dueTo: due === 'overdue' ? addDays(today, -1) : due === 'week' ? addDays(today, 7) : undefined,
    // A search is sorted by how well it matches.
    sort:
      q !== undefined ? undefined : sort === 'due' || due ? ('dueDate' as const) : ('-createdAt' as const),
  };
}
