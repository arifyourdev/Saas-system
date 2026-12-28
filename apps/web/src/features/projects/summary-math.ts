import type { ProjectSummary, StatusCategory, WorkflowStatus } from '@saas/contracts';

export interface CategoryShare {
  category: StatusCategory;
  total: number;
  /** Of all tasks, from 0 to 1. */
  share: number;
  /** Where the arc starts on the ring, from 0 to 1. */
  from: number;
  /** The columns that belong to it, if there are several to tell apart. */
  columns: { status: WorkflowStatus; total: number }[];
}

/** From finished to not yet started, clockwise. */
const order: StatusCategory[] = ['done', 'in_progress', 'todo', 'backlog', 'cancelled'];

/** Columns can have any name, but what they mean is one of five things, which is what a ring can show. */
export function byCategory(statuses: ProjectSummary['statuses']): CategoryShare[] {
  const all = statuses.reduce((sum, { total }) => sum + total, 0);
  let from = 0;
  return order.flatMap((category) => {
    const columns = statuses.filter(({ status }) => status.category === category);
    if (columns.length === 0) return [];
    const total = columns.reduce((sum, column) => sum + column.total, 0);
    const share = all === 0 ? 0 : total / all;
    const start = from;
    from += share;
    return [{ category, total, share, from: start, columns }];
  });
}

/** Whole numbers for the axis, from 0 to at least `highest`, and never more than five of them. */
export function ticksUpTo(highest: number): number[] {
  const rough = Math.max(highest, 1) / 4;
  const size = 10 ** Math.floor(Math.log10(rough));
  const step = Math.max(1, ([1, 2, 5, 10].find((times) => times * size >= rough) ?? 10) * size);
  const count = Math.ceil(Math.max(highest, 1) / step);
  return Array.from({ length: count + 1 }, (_, index) => index * step);
}

/** "3 more than the week before". */
export function compare(now: number, before: number): string {
  if (now === before) return 'Same as the week before';
  return `${Math.abs(now - before)} ${now > before ? 'more' : 'fewer'} than the week before`;
}
