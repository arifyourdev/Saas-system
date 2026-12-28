import { clsx } from 'clsx';
import type { ReactNode } from 'react';

interface CardProps {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}

/** One of several things on an overview, with its own heading. */
export function Card({ title, description, actions, className, children }: CardProps) {
  return (
    <section
      className={clsx(
        'grid min-w-0 content-start gap-4 rounded-xl border border-line bg-panel p-4 sm:p-5',
        className,
      )}
    >
      <div className="flex items-start justify-between gap-4">
        <div className="grid gap-0.5">
          <h2 className="text-[0.9375rem] font-semibold tracking-tight">{title}</h2>
          {description ? <p className="text-[0.8125rem] text-pretty text-ink-soft">{description}</p> : null}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}
