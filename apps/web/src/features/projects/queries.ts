'use client';

import type { Milestone, WorkflowStatus, Label } from '@saas/contracts';
import { useQuery, type UseQueryResult } from '@tanstack/react-query';

import { ok } from '@/api/client';
import { readAll } from '@/api/use-list';
import { useApi } from '@/services';
import { useOrg } from '../org/org-context';

export function useProject(projectId: string, enabled = true) {
  const api = useApi();
  const { orgId, keys } = useOrg();
  return useQuery({
    queryKey: keys.project(projectId).detail,
    queryFn: () =>
      ok(api.GET('/v1/orgs/{orgId}/projects/{projectId}', { params: { path: { orgId, projectId } } })),
    enabled,
  });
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

export function useMilestones(projectId: string): UseQueryResult<Milestone[]> {
  const api = useApi();
  const { orgId, keys } = useOrg();
  return useQuery({
    queryKey: keys.project(projectId).milestones,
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
