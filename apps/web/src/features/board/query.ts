import { queryOptions } from '@tanstack/react-query';

import { ok, type Api } from '@/api/client';
import { keys } from '@/api/keys';
import { toBoardQuery, type TaskFilters } from '../tasks/filters';

/** How many tasks a column shows at first, and at most. Whoever needs more is better served by a list. */
export const few = 50;
export const many = 100;

export function boardQuery(api: Api, orgId: string, projectId: string, filters: TaskFilters, limit = few) {
  const query = toBoardQuery(filters);
  return queryOptions({
    queryKey: [...keys.org(orgId).project(projectId).board, query, limit],
    queryFn: () =>
      ok(
        api.GET('/v1/orgs/{orgId}/projects/{projectId}/board', {
          params: { path: { orgId, projectId }, query: { ...query, limit } },
        }),
      ),
  });
}
