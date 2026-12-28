'use client';

import type { ProjectSummary, StatusCategory } from '@saas/contracts';
import { Tooltip } from '@base-ui/react/tooltip';
import { clsx } from 'clsx';
import Link from 'next/link';
import { useState, type ReactNode } from 'react';

import { formatDay, formatNumber, plural } from '@/lib/format';
import { categoryNames } from '../tasks/bits';
import { byCategory, ticksUpTo } from './summary-math';

const categoryColors: Record<StatusCategory, string> = {
  done: 'var(--color-chart-done)',
  in_progress: 'var(--color-chart-doing)',
  todo: 'var(--color-chart-todo)',
  backlog: 'var(--color-chart-backlog)',
  cancelled: 'var(--color-chart-rest)',
};

const radius = 62;
const thickness = 20;
const around = 2 * Math.PI * radius;

/** How the tasks are spread. The list beside it says the same in numbers, and leads to the tasks. */
export function StatusRing({
  statuses,
  listHref,
}: {
  statuses: ProjectSummary['statuses'];
  listHref: string;
}) {
  const [active, setActive] = useState<StatusCategory | null>(null);
  const parts = byCategory(statuses);
  const all = parts.reduce((sum, { total }) => sum + total, 0);
  const shown = parts.find(({ category }) => category === active);
  const drawn = parts.filter(({ total }) => total > 0);
  return (
    <div className="flex flex-wrap items-center justify-center gap-x-8 gap-y-5">
      <div className="relative size-38 shrink-0">
        <svg viewBox="0 0 152 152" aria-hidden className="size-full -rotate-90">
          <circle
            cx="76"
            cy="76"
            r={radius}
            fill="none"
            stroke="var(--color-sunken)"
            strokeWidth={thickness}
          />
          {drawn.map(({ category, share, from }) => {
            // Two pixels of the surface between neighbors, so that colors never touch.
            const length = Math.max(share * around - (drawn.length > 1 ? 2 : 0), 1);
            return (
              <circle
                key={category}
                cx="76"
                cy="76"
                r={radius}
                fill="none"
                stroke={categoryColors[category]}
                strokeWidth={active === category ? thickness + 4 : thickness}
                strokeDasharray={`${length} ${around - length}`}
                strokeDashoffset={-from * around}
                className={clsx(
                  'transition-[opacity,stroke-width] duration-150',
                  active && active !== category && 'opacity-35',
                )}
                onPointerEnter={() => {
                  setActive(category);
                }}
                onPointerLeave={() => {
                  setActive(null);
                }}
              />
            );
          })}
        </svg>
        <div
          aria-hidden
          className="pointer-events-none absolute inset-0 grid place-content-center justify-items-center"
        >
          <span className="text-2xl leading-7 font-semibold tracking-tight">
            {formatNumber(shown?.total ?? all)}
          </span>
          <span className="max-w-20 truncate text-xs text-ink-soft">
            {shown ? categoryNames[shown.category] : all === 1 ? 'task' : 'tasks'}
          </span>
        </div>
      </div>
      <ul aria-label="Tasks by status" className="grid min-w-52 flex-1 gap-0.5">
        {parts.map(({ category, total, share, columns }) => (
          <li
            key={category}
            onPointerEnter={() => {
              setActive(category);
            }}
            onPointerLeave={() => {
              setActive(null);
            }}
          >
            <Link
              href={`${listHref}?category=${category}&state=all`}
              className="-mx-2 grid grid-cols-[0.625rem_minmax(0,1fr)_auto_2.75rem] items-baseline gap-x-2.5 rounded-md px-2 py-1.5 hover:bg-hover"
            >
              <span
                aria-hidden
                className="size-2.5 rounded-[3px]"
                style={{ background: categoryColors[category] }}
              />
              <span className="min-w-0">
                <span className="font-medium">{categoryNames[category]}</span>
                {columns.length > 1 ? (
                  <span className="block truncate text-xs text-ink-soft">
                    {columns.map((column) => `${column.status.name} ${column.total}`).join(' · ')}
                  </span>
                ) : null}
              </span>
              <span className="font-semibold tabular-nums">{formatNumber(total)}</span>
              <span className="text-right text-xs text-ink-soft tabular-nums">
                {Math.round(share * 100)}%
              </span>
            </Link>
          </li>
        ))}
      </ul>
    </div>
  );
}

const flows = [
  { name: 'Created', field: 'created', color: 'var(--color-chart-backlog)' },
  { name: 'Finished', field: 'finished', color: 'var(--color-chart-done)' },
] as const;

/** What came in and what got done, week by week. More of the first than of the second means that work piles up. */
export function WeeksChart({ weeks, asTable }: { weeks: ProjectSummary['weeks']; asTable: boolean }) {
  const ticks = ticksUpTo(Math.max(...weeks.flatMap(({ created, finished }) => [created, finished])));
  const top = ticks.at(-1) ?? 1;
  const sum = (field: 'created' | 'finished') => weeks.reduce((total, week) => total + week[field], 0);
  if (asTable) return <WeeksTable weeks={weeks} />;
  return (
    <div className="grid gap-3">
      <ul aria-hidden className="flex gap-4 text-xs text-ink-soft">
        {flows.map(({ name, color }) => (
          <li key={name} className="flex items-center gap-1.5">
            <span className="size-2.5 rounded-[3px]" style={{ background: color }} />
            {name}
          </li>
        ))}
      </ul>
      <div
        role="img"
        aria-label={`In the last ${plural(weeks.length, 'week')}, ${plural(sum('created'), 'task')} came in and ${sum('finished')} got finished.`}
        className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2"
      >
        <div aria-hidden className="relative h-40 w-6 text-right text-[0.6875rem] text-ink-soft tabular-nums">
          {ticks.map((tick) => (
            <span
              key={tick}
              className="absolute right-0 translate-y-1/2 leading-none"
              style={{ bottom: `${(tick / top) * 100}%` }}
            >
              {tick}
            </span>
          ))}
        </div>
        <div aria-hidden className="relative h-40">
          {ticks.map((tick) => (
            <span
              key={tick}
              className={clsx(
                'absolute inset-x-0 border-t',
                tick === 0 ? 'border-line-strong/60' : 'border-line/70',
              )}
              style={{ bottom: `${(tick / top) * 100}%` }}
            />
          ))}
          <div className="absolute inset-0 flex">
            {weeks.map((week) => (
              <ChartTip
                key={week.from}
                title={`${formatDay(week.from)} to ${formatDay(week.to)}`}
                rows={flows.map(({ name, field, color }) => ({ name, color, value: week[field] }))}
              >
                <div className="flex h-full flex-1 items-end justify-center gap-0.5 rounded-t-md hover:bg-hover/70">
                  {flows.map(({ field, color }) => (
                    <span
                      key={field}
                      className="w-[36%] max-w-4 rounded-t-[4px]"
                      style={{ height: `${(week[field] / top) * 100}%`, background: color }}
                    />
                  ))}
                </div>
              </ChartTip>
            ))}
          </div>
        </div>
        <div aria-hidden className="col-start-2 flex pt-1.5 text-[0.6875rem] text-ink-soft">
          {weeks.map(({ to }, index) => (
            <span
              key={to}
              // On a phone there is only room for every other one. The last is always there.
              className={clsx(
                'flex-1 text-center whitespace-nowrap',
                (weeks.length - 1 - index) % 2 === 1 && 'max-sm:invisible',
              )}
            >
              {formatDay(to)}
            </span>
          ))}
        </div>
      </div>
    </div>
  );
}

function WeeksTable({ weeks }: { weeks: ProjectSummary['weeks'] }) {
  return (
    <table className="w-full text-left tabular-nums [&_td]:py-1.5 [&_th]:py-1.5 [&_tr]:border-b [&_tr]:border-line">
      <thead>
        <tr className="text-xs text-ink-soft">
          <th scope="col" className="font-medium">
            Week
          </th>
          {flows.map(({ name }) => (
            <th key={name} scope="col" className="text-right font-medium">
              {name}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {weeks.toReversed().map((week) => (
          <tr key={week.from}>
            <th scope="row" className="font-normal">
              {formatDay(week.from)} to {formatDay(week.to)}
            </th>
            {flows.map(({ field }) => (
              <td key={field} className="text-right">
                {week[field]}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

interface TipRow {
  name: string;
  color: string;
  value: number;
}

/** Follows the pointer from mark to mark. Everything in it is in the table too. */
function ChartTip({
  title,
  rows,
  children,
}: {
  title: string;
  rows: TipRow[];
  children: React.ReactElement;
}) {
  return (
    <Tooltip.Root>
      <Tooltip.Trigger render={children} delay={0} />
      <Tooltip.Portal>
        <Tooltip.Positioner side="top" sideOffset={6} className="pointer-events-none z-50">
          <Tooltip.Popup className="grid gap-1.5 rounded-md border border-line bg-raised px-3 py-2 text-xs shadow-float">
            <span className="text-ink-soft">{title}</span>
            {rows.map(({ name, color, value }) => (
              <span key={name} className="flex items-center gap-2">
                <span className="h-0.5 w-3 rounded-full" style={{ background: color }} />
                <span className="min-w-4 text-right font-semibold tabular-nums">{value}</span>
                <span className="text-ink-soft">{name}</span>
              </span>
            ))}
          </Tooltip.Popup>
        </Tooltip.Positioner>
      </Tooltip.Portal>
    </Tooltip.Root>
  );
}

interface BarRow {
  key: string;
  name: ReactNode;
  value: number;
  href: string;
  /** Stands next to the number, such as how many of them are late. */
  note?: ReactNode;
}

/** Amounts side by side. Every row has its number, and leads to what it counts. */
export function Bars({ label, rows }: { label: string; rows: BarRow[] }) {
  const most = Math.max(1, ...rows.map(({ value }) => value));
  return (
    // All rows share their columns. Otherwise a note would make its bar shorter than another of the same value.
    <ul
      aria-label={label}
      className="-mx-2 grid grid-cols-[minmax(6.5rem,32%)_minmax(0,1fr)_auto] gap-x-3 gap-y-0.5"
    >
      {rows.map(({ key, name, value, href, note }) => (
        <li key={key} className="col-span-full grid grid-cols-subgrid">
          <Link
            href={href}
            className="col-span-full grid min-h-9 grid-cols-subgrid items-center rounded-md px-2 py-1 hover:bg-hover"
          >
            <span className="flex min-w-0 items-center gap-2">{name}</span>
            <span aria-hidden className="h-3">
              <span
                className="block h-full rounded-r-[4px] bg-chart-doing"
                style={{ width: value === 0 ? '2px' : `${(value / most) * 100}%` }}
              />
            </span>
            <span className="flex min-w-6 items-baseline justify-end gap-2">
              {note}
              <span className="font-semibold tabular-nums">{formatNumber(value)}</span>
            </span>
          </Link>
        </li>
      ))}
    </ul>
  );
}
