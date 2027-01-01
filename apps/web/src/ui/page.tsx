import { clsx } from 'clsx';
import type { ReactNode } from 'react';

import { Title } from './title';

interface PageProps {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  /** `text` for forms and settings, which are hard to read when stretched. */
  width?: 'text' | 'full';
  children: ReactNode;
}

export function Page({ title, description, actions, width = 'full', children }: PageProps) {
  return (
    <div
      className={clsx('grid w-full gap-6 px-4 py-6 sm:px-6', width === 'text' ? 'max-w-3xl' : 'max-w-6xl')}
    >
      <Title text={title} />
      <header className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
        <div className="grid min-w-0 gap-1">
          <h1 className="text-xl font-semibold tracking-tight wrap-anywhere">{title}</h1>
          {description ? <div className="max-w-prose text-pretty text-ink-soft">{description}</div> : null}
        </div>
        {actions ? <div className="flex flex-wrap items-center gap-2">{actions}</div> : null}
      </header>
      {children}
    </div>
  );
}

export function Section({ title, description, actions, children }: Omit<PageProps, 'width'>) {
  return (
    <section className="grid gap-3">
      <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-2">
        <div className="grid gap-0.5">
          <h2 className="font-semibold">{title}</h2>
          {description ? <div className="max-w-prose text-pretty text-ink-soft">{description}</div> : null}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}

export function Panel({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div className={clsx('rounded-lg border border-line bg-panel p-4 sm:p-5', className)}>{children}</div>
  );
}

/** Rows in a frame, with a line between them. */
export function Rows({ label, children }: { label: string; children: ReactNode }) {
  return (
    <ul
      aria-label={label}
      className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-panel"
    >
      {children}
    </ul>
  );
}
export function Row({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <li
      className={clsx('flex min-h-12 flex-wrap items-center gap-x-4 gap-y-1.5 px-3 py-2 sm:px-4', className)}
    >
      {children}
    </li>
  );
}

/** A table that scrolls by itself on a narrow screen, so that the page does not. */
export function Table({ label, head, children }: { label: string; head: string[]; children: ReactNode }) {
  return (
    <div
      // `relative` keeps names for screen readers inside. Otherwise they make the page itself wider in Safari.
      className="relative overflow-x-auto rounded-lg border border-line bg-panel"
      role="region"
      aria-label={label}
      // So that someone without a mouse can scroll it.
      tabIndex={0}
    >
      <table className="w-full border-collapse text-left [&_td]:px-3 [&_td]:py-2.5 sm:[&_td]:px-4 [&_tbody_tr]:border-t [&_tbody_tr]:border-line">
        <thead>
          <tr className="bg-sunken text-xs text-ink-soft">
            {head.map((name) => (
              <th key={name} scope="col" className="px-3 py-2.5 font-semibold whitespace-nowrap sm:px-4">
                {name || <span className="sr-only">Actions</span>}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}
