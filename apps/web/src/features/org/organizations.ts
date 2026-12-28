'use client';

import { useQuery } from '@tanstack/react-query';

import { ok } from '@/api/client';
import { keys } from '@/api/keys';
import { readAll } from '@/api/use-list';
import { useApi } from '@/services';

export function useOrganizations() {
  const api = useApi();
  return useQuery({
    queryKey: keys.organizations,
    queryFn: () =>
      readAll((cursor) => ok(api.GET('/v1/orgs', { params: { query: { cursor, limit: 100 } } }))),
  });
}

export function useProfile() {
  const api = useApi();
  return useQuery({ queryKey: keys.me, queryFn: () => ok(api.GET('/v1/me')), staleTime: 5 * 60_000 });
}
