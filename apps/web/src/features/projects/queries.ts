'use client';

import type { Milestone, WorkflowStatus, Label } from '@saas/contracts';
import { queryOptions, useQuery, type UseQueryResult } from '@tanstack/react-query';

import { ok, type Api } from '@/api/client';
import { keys as allKeys } from '@/api/keys';
import { readAll } from '@/api/use-list';
import { useApi } from '@/services';
import { useOrg } from '../org/org-context';

export const projectQuery = (api: Api, orgId: string, projectId: string) =>
  queryOptions({
    queryKey: allKeys.org(orgId).project(projectId).detail,
    queryFn: () =>
      ok(api.GET('/v1/orgs/{orgId}/projects/{projectId}', { params: { path: { orgId, projectId } } })),
  });

export function useProject(projectId: string, enabled = true) {
  const { orgId } = useOrg();
  return useQuery({ ...projectQuery(useApi(), orgId, projectId), enabled });
}

/** Enough to name most of the projects in a long list with one request. */
export function useFirstProjects(enabled = true) {
  const api = useApi();
  const { orgId, keys } = useOrg();
  return useQuery({
    queryKey: [...keys.projects, 'first'],
    queryFn: async () =>
      (await ok(api.GET('/v1/orgs/{orgId}/projects', { params: { path: { orgId }, query: { limit: 100 } } })))
        .data,
    enabled,
    staleTime: 5 * 60_000,
  });
}

export function useStatuses(projectId: string): UseQueryResult<WorkflowStatus[]> {
  const api = useApi();
  const { orgId, keys } = useOrg();
  return useQuery({
    queryKey: keys.project(projectId).statuses,
    queryFn: async () =>
      (
        await ok(
          api.GET('/v1/orgs/{orgId}/projects/{projectId}/statuses', {
            params: { path: { orgId, projectId } },
          }),
        )
      ).data,
    staleTime: 5 * 60_000,
  });
}

/** Their counts of tasks are only kept up to date for a page that asks for the progress. Most only need the names. */
export function useMilestones(
  projectId: string,
  need: 'names' | 'progress' = 'names',
): UseQueryResult<Milestone[]> {
  const api = useApi();
  const { orgId, keys } = useOrg();
  const { milestones, progress } = keys.project(projectId);
  return useQuery({
    queryKey: need === 'names' ? milestones : progress,
    queryFn: () =>
      readAll((cursor) =>
        ok(
          api.GET('/v1/orgs/{orgId}/projects/{projectId}/milestones', {
            params: { path: { orgId, projectId }, query: { cursor, limit: 100 } },
          }),
        ),
      ),
    staleTime: 60_000,
  });
}

export function useLabels(): UseQueryResult<Label[]> {
  const api = useApi();
  const { orgId, keys } = useOrg();
  return useQuery({
    queryKey: keys.labels,
    queryFn: () =>
      readAll((cursor) =>
        ok(
          api.GET('/v1/orgs/{orgId}/labels', { params: { path: { orgId }, query: { cursor, limit: 100 } } }),
        ),
      ),
    staleTime: 5 * 60_000,
  });
}
