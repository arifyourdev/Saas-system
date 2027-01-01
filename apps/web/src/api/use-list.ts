'use client';

import {
  useInfiniteQuery,
  type InfiniteData,
  type QueryKey,
  type UseInfiniteQueryResult,
} from '@tanstack/react-query';

import { useApi } from '@/services';
import type { Api } from './client';

interface PageOf<T> {
  data: T[];
  nextCursor: string | null;
}

type ReadPage<T> = (api: Api, cursor: string | undefined) => Promise<PageOf<T>>;

export const listQuery = <T>(api: Api, queryKey: QueryKey, read: ReadPage<T>) => ({
  queryKey,
  queryFn: ({ pageParam }: { pageParam: string | undefined }) => read(api, pageParam),
  initialPageParam: undefined,
  getNextPageParam: (page: PageOf<T>) => page.nextCursor ?? undefined,
});

/** A list that comes in pages, as one array. */
export function useList<T>(
  queryKey: QueryKey,
  read: ReadPage<T>,
  options: { enabled?: boolean; keepPrevious?: boolean } = {},
): UseInfiniteQueryResult<T[]> {
  return useInfiniteQuery<PageOf<T>, Error, T[], QueryKey, string | undefined>({
    ...listQuery(useApi(), queryKey, read),
    select: flatten,
    enabled: options.enabled ?? true,
    ...(options.keepPrevious ? { placeholderData: (previous) => previous } : {}),
  });
}

const flatten = <T>(data: InfiniteData<PageOf<T>>): T[] => data.pages.flatMap((page) => page.data);

/** Every entry of a list that is short by nature, such as labels. Stops at a thousand, in case it is not. */
export async function readAll<T>(read: (cursor: string | undefined) => Promise<PageOf<T>>): Promise<T[]> {
  const all: T[] = [];
  let cursor: string | undefined;
  do {
    const page = await read(cursor);
    all.push(...page.data);
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined && all.length < 1_000);
  return all;
}
