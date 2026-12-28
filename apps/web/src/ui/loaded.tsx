'use client';

import type { UseInfiniteQueryResult, UseQueryResult } from '@tanstack/react-query';
import { clsx } from 'clsx';
import type { ReactNode } from 'react';

import { ApiError, describeError, isProblem } from '@/api/problem';
import { Button } from './button';
import { Notice } from './notice';

type Query<T> = Pick<UseQueryResult<T>, 'data' | 'error' | 'refetch' | 'isFetching'>;

interface LoadedProps<T> {
  query: Query<T>;
  /** In the shape of what is coming, so that nothing jumps when it arrives. */
  skeleton?: ReactNode;
  children: (data: T) => ReactNode;
}

/** Shows what a query gave. What was read before stays on the screen while it is read again, or if that fails. */
export function Loaded<T>({ query, skeleton = <Skeleton rows={4} />, children }: LoadedProps<T>) {
  if (query.data !== undefined) return children(query.data);
  if (query.error) return <Failure query={query} />;
  return (
    <div role="status">
      <span className="sr-only">Loading</span>
      {skeleton}
    </div>
  );
}

function Failure({ query }: { query: Query<unknown> }) {
  const { error } = query;
  const final = error instanceof ApiError && error.problem.status < 500 && error.code !== 'rate_limited';
  return (
    <Notice
      tone={final ? 'warn' : 'bad'}
      announce
      action={
        final ? null : (
          <Button size="sm" pending={query.isFetching} onClick={() => void query.refetch()}>
            Try again
          </Button>
        )
      }
    >
      {isProblem(error, 'not_found')
        ? 'This does not exist, or you do not have access to it.'
        : isProblem(error, 'forbidden')
          ? 'You do not have access to this. Ask an administrator of the organization if you need it.'
          : describeError(error)}
    </Notice>
  );
}

export function Skeleton({ rows = 1, className = 'h-9' }: { rows?: number; className?: string }) {
  return (
    <div className="grid gap-2" aria-hidden>
      {Array.from({ length: rows }, (_, row) => (
        <div key={row} className={clsx('animate-pulse rounded-md bg-hover', className)} />
      ))}
    </div>
  );
}

/** Where a list would be. Says why it is empty and what to do about it. */
export function Empty({
  title,
  children,
  action,
}: {
  title: string;
  children?: ReactNode;
  action?: ReactNode;
}) {
  return (
    <div className="grid justify-items-center gap-3 rounded-lg border border-dashed border-line-strong/50 px-6 py-10 text-center">
      <div className="grid gap-1">
        <p className="font-medium">{title}</p>
        {children ? <div className="max-w-prose text-pretty text-ink-soft">{children}</div> : null}
      </div>
      {action}
    </div>
  );
}

type Pages = Pick<UseInfiniteQueryResult, 'hasNextPage' | 'isFetchingNextPage' | 'fetchNextPage'>;
export function More({ query, label = 'Show more' }: { query: Pages; label?: string }) {
  if (!query.hasNextPage) return null;
  return (
    <div className="mt-3">
      <Button size="sm" pending={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
        {label}
      </Button>
    </div>
  );
}
