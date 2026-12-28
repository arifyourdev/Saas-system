import type { Label, StatusCategory, Task, TaskPriority } from '@saas/contracts';
import { clsx } from 'clsx';
import {
  CalendarDays,
  Check,
  ChevronDown,
  ChevronsUp,
  ChevronUp,
  Circle,
  CircleCheck,
  CircleDashed,
  CircleDot,
  CircleX,
  CornerDownRight,
  Equal,
  Minus,
  type LucideIcon,
} from 'lucide-react';

import { formatDay, today } from '@/lib/format';
import { Badge, type Tone } from '@/ui/badge';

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

export const statusTones: Record<StatusCategory, Tone> = {
  backlog: 'neutral',
  todo: 'neutral',
  in_progress: 'brand',
  done: 'good',
  cancelled: 'neutral',
};

/** The name of a column in the color of what it means. */
export function StatusChip({ status }: { status: Task['status'] }) {
  return (
    <Badge tone={statusTones[status.category]}>
      <span className="max-w-36 truncate">{status.name}</span>
    </Badge>
  );
}

/** Tells a task from a subtask, where both stand in one list. */
export function TaskMark({ subtask, className = 'size-4' }: { subtask: boolean; className?: string }) {
  const Icon = subtask ? CornerDownRight : Check;
  return (
    <span
      title={subtask ? 'Subtask' : 'Task'}
      className={clsx(
        'inline-flex shrink-0 items-center justify-center rounded-[4px] text-white',
        subtask ? 'bg-teal' : 'bg-brand',
        className,
      )}
    >
      <Icon aria-hidden className="size-3/4" strokeWidth={3} />
      {subtask ? <span className="sr-only">Subtask</span> : null}
    </span>
  );
}

/** Up is urgent and down can wait. The shape says it without the color. */
const priorityLooks: Record<TaskPriority, [LucideIcon, string]> = {
  none: [Minus, 'text-ink-soft/70'],
  low: [ChevronDown, 'text-brand-ink'],
  medium: [Equal, 'text-warn'],
  high: [ChevronUp, 'text-bad'],
  urgent: [ChevronsUp, 'text-bad'],
};

/** What people say and write, such as WEB-42. Crossed out when the task is closed. */
export function TaskKey({ task }: { task: Pick<Task, 'key' | 'parentId' | 'status'> }) {
  return (
    <span className="inline-flex min-w-0 items-center gap-1.5 text-xs font-medium text-ink-soft">
      <TaskMark subtask={task.parentId !== null} />
      <span className={clsx('truncate', isClosed(task.status.category) && 'line-through')}>{task.key}</span>
    </span>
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
  const [Icon, look] = priorityLooks[priority];
  return (
    <span title={alone ? name : undefined} className="shrink-0">
      <Icon aria-hidden className={clsx('size-4', look)} strokeWidth={2.75} />
      {alone ? <span className="sr-only">{name}</span> : null}
    </span>
  );
}

export function LabelDot({ color }: { color: string }) {
  return <span aria-hidden className="size-2.5 shrink-0 rounded-full" style={{ background: color }} />;
}

/** People choose any color, so only a little of it goes into the background. The name stays readable on all of them. */
export function LabelChip({ label }: { label: Label }) {
  return (
    <span
      className="inline-flex h-5 max-w-40 items-center gap-1.5 rounded-sm px-1.5 text-xs font-medium text-ink"
      style={{ background: `color-mix(in oklab, ${label.color} 17%, var(--color-panel))` }}
    >
      <span aria-hidden className="size-1.5 shrink-0 rounded-full" style={{ background: label.color }} />
      <span className="truncate">{label.name}</span>
    </span>
  );
}

export function LabelChips({ ids, labels }: { ids: string[]; labels: Label[] | undefined }) {
  const chosen = (labels ?? []).filter(({ id }) => ids.includes(id));
  return chosen.map((label) => <LabelChip key={label.id} label={label} />);
}

export function DueDay({
  day,
  closed = false,
  chip = false,
}: {
  day: string;
  closed?: boolean;
  /** With a frame, for places with a lot around it. */
  chip?: boolean;
}) {
  const now = today();
  const overdue = !closed && day < now;
  const close = !closed && day === now;
  return (
    <span
      className={clsx(
        'inline-flex items-center gap-1 text-[0.8125rem] whitespace-nowrap',
        overdue ? 'font-medium text-bad' : close ? 'font-medium text-warn' : 'text-ink-soft',
        chip && 'h-5 rounded-sm border px-1 text-xs!',
        chip &&
          (overdue
            ? 'border-bad/40 bg-bad-wash'
            : close
              ? 'border-warn/40 bg-warn-wash'
              : 'border-line bg-panel'),
      )}
    >
      <CalendarDays aria-hidden className="size-3.5" />
      <span className="sr-only">{overdue ? 'Overdue since' : 'Due'}</span>
      {day === now && !closed ? 'Today' : formatDay(day)}
    </span>
  );
}
