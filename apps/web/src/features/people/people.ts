'use client';

import type { Person } from '@saas/contracts';
import { keepPreviousData, useQuery } from '@tanstack/react-query';

import { ok } from '@/api/client';
import { useDebounced } from '@/lib/use-debounced';
import { useApi } from '@/services';
import { useOrg } from '../org/org-context';

/** Members whose name or address has this text in it. The first few by name if there is none. */
export function usePeople(text: string, enabled = true) {
  const api = useApi();
  const { orgId, keys } = useOrg();
  const q = useDebounced(text.trim());
  const query = useQuery({
    queryKey: [...keys.members, 'search', q],
    queryFn: async () => {
      const page = await ok(
        api.GET('/v1/orgs/{orgId}/members', {
          params: { path: { orgId }, query: { q: q || undefined, limit: 20 } },
        }),
      );
      return page.data;
    },
    enabled,
    placeholderData: keepPreviousData,
  });
  return { people: query.data ?? [], pending: query.isFetching || q !== text.trim() };
}

/** Enough to name most of the people in a long list with one request. */
export function useFirstMembers() {
  const api = useApi();
  const { orgId, keys } = useOrg();
  return useQuery({
    queryKey: [...keys.members, 'first'],
    queryFn: async () =>
      (await ok(api.GET('/v1/orgs/{orgId}/members', { params: { path: { orgId }, query: { limit: 100 } } })))
        .data,
    staleTime: 5 * 60_000,
  });
}

/** Someone known only by ID, such as in a history or an address. */
export function useMemberName(userId: string | null, known: Person[] = []): string | undefined {
  const api = useApi();
  const { orgId, me, keys } = useOrg();
  const near = [me, ...known].find((person) => person.userId === userId)?.displayName;
  const { data } = useQuery({
    queryKey: [...keys.members, 'one', userId],
    queryFn: () =>
      ok(api.GET('/v1/orgs/{orgId}/members/{userId}', { params: { path: { orgId, userId: userId ?? '' } } })),
    enabled: userId !== null && near === undefined,
    staleTime: 5 * 60_000,
  });
  return near ?? data?.displayName;
}
