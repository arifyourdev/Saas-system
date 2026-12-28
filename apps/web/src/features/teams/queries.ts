'use client';

import type { Team } from '@saas/contracts';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';

import { ok } from '@/api/client';
import { readAll } from '@/api/use-list';
import { useApi } from '@/services';
import { useOrg } from '../org/org-context';

/** Every team, for choosing one. */
export function useTeams(enabled = true): UseQueryResult<Team[]> {
  const api = useApi();
  const { orgId, keys } = useOrg();
  return useQuery({
    queryKey: [...keys.teams, 'all'],
    queryFn: () =>
      readAll((cursor) =>
        ok(api.GET('/v1/orgs/{orgId}/teams', { params: { path: { orgId }, query: { cursor, limit: 100 } } })),
      ),
    enabled,
  });
}
