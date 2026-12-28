'use client';

import type { Role } from '@saas/contracts';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';

import { ok } from '@/api/client';
import { useApi } from '@/services';
import { useOrg } from '../org/org-context';

export function useRoles(): UseQueryResult<Role[]> {
  const api = useApi();
  const { orgId, keys } = useOrg();
  return useQuery({
    queryKey: keys.roles,
    queryFn: async () => (await ok(api.GET('/v1/orgs/{orgId}/roles', { params: { path: { orgId } } }))).data,
    staleTime: 5 * 60_000,
  });
}
