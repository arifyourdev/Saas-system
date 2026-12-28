import type { Label, StatusCategory, TaskPriority } from '@saas/contracts';
import { clsx } from 'clsx';
import {
  CalendarDays,
  Circle,
  CircleCheck,
  CircleDashed,
  CircleDot,
  CircleX,
  Flame,
  type LucideIcon,
} from 'lucide-react';

import { formatDay, today } from '@/lib/format';

const statusLooks: Record<StatusCategory, [LucideIcon, string]> = {
  backlog: [CircleDashed, 'text-ink-soft'],
  todo: [Circle, 'text-ink-soft'],
  in_progress: [CircleDot, 'text-brand-ink'],
  done: [CircleCheck, 'text-good'],
  cancelled: [CircleX, 'text-ink-soft'],
};
export const categoryNames: Record<StatusCategory, string> = {
  backlog: 'Backlog',
  todo: 'To do',
  in_progress: 'In progress',
  done: 'Done',
  cancelled: 'Cancelled',
};
export const isClosed = (category: StatusCategory): boolean =>
  category === 'done' || category === 'cancelled';

export function StatusIcon({ category }: { category: StatusCategory }) {
  const [Icon, look] = statusLooks[category];
  return <Icon aria-hidden className={clsx('size-4 shrink-0', look)} />;
}

/** How many of three bars are filled. */
const bars: Record<TaskPriority, number> = { none: 0, low: 1, medium: 2, high: 3, urgent: 3 };

function PriorityBars({ priority }: { priority: TaskPriority }) {
  return (
    <svg
      viewBox="0 0 16 16"
      fill="currentColor"
      aria-hidden
      className={clsx('size-4', priority === 'high' ? 'text-warn' : 'text-ink-soft')}
    >
      {[0, 1, 2].map((bar) => (
        <rect
          key={bar}
          x={2 + bar * 4.4}
          y={9.5 - bar * 3.5}
          width="3.2"
          height={4.5 + bar * 3.5}
          rx="1"
          opacity={bar < bars[priority] ? 1 : 0.28}
        />
      ))}
    </svg>
  );
}

export const priorityNames: Record<TaskPriority, string> = {
  none: 'No priority',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  urgent: 'Urgent',
};

export function PriorityIcon({ priority, alone = false }: { priority: TaskPriority; alone?: boolean }) {
  const name = priority === 'none' ? priorityNames.none : `${priorityNames[priority]} priority`;
  return (
    <span title={alone ? name : undefined} className="shrink-0">
      {priority === 'urgent' ? (
        <Flame aria-hidden className="size-4 text-bad" />
      ) : (
        <PriorityBars priority={priority} />
      )}
      {alone ? <span className="sr-only">{name}</span> : null}
    </span>
  );
}

export function LabelDot({ color }: { color: string }) {
  return <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: color }} />;
}

/** The color is only a dot. As a background it would make some names unreadable, since people choose any color. */
export function LabelChip({ label }: { label: Label }) {
  return (
    <span className="inline-flex h-5.5 max-w-40 items-center gap-1.5 rounded-full border border-line bg-panel px-2 text-xs">
      <LabelDot color={label.color} />
      <span className="truncate">{label.name}</span>
    </span>
  );
}

export function LabelChips({ ids, labels }: { ids: string[]; labels: Label[] | undefined }) {
  const chosen = (labels ?? []).filter(({ id }) => ids.includes(id));
  return chosen.map((label) => <LabelChip key={label.id} label={label} />);
}

export function DueDay({ day, closed = false }: { day: string; closed?: boolean }) {
  const now = today();
  const overdue = !closed && day < now;
  return (
    <span
      className={clsx(
        'inline-flex items-center gap-1 text-[0.8125rem] whitespace-nowrap',
        overdue ? 'font-medium text-bad' : !closed && day === now ? 'font-medium text-warn' : 'text-ink-soft',
      )}
    >
      <CalendarDays aria-hidden className="size-3.5" />
      <span className="sr-only">{overdue ? 'Overdue since' : 'Due'}</span>
      {day === now && !closed ? 'Today' : formatDay(day)}
    </span>
  );
}
