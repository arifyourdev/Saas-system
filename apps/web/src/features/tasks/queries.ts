'use client';

import type { TaskDetail, UpdateTask } from '@saas/contracts';
import { queryOptions, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { ifVersion, ok, type Api } from '@/api/client';
import { keys as allKeys } from '@/api/keys';
import { describeError } from '@/api/problem';
import { today } from '@/lib/format';
import { useApi, useServices } from '@/services';
import { useOrg } from '../org/org-context';
import { useTaskCache } from './cache';
import { toTaskQuery, type TaskFilters } from './filters';

export const taskQuery = (api: Api, orgId: string, taskId: string) =>
  queryOptions({
    queryKey: allKeys.org(orgId).task(taskId).detail,
    queryFn: () => ok(api.GET('/v1/orgs/{orgId}/tasks/{taskId}', { params: { path: { orgId, taskId } } })),
  });

export function useTask(taskId: string) {
  const { orgId } = useOrg();
  return useQuery(taskQuery(useApi(), orgId, taskId));
}

/** What a list of tasks is called in the cache, and how its pages are read. */
export function taskPages(orgId: string, filters: TaskFilters, limit = 50) {
  const query = toTaskQuery(filters, today());
  return {
    key: [...allKeys.org(orgId).tasks, query, limit],
    read: (api: Api, cursor: string | undefined) =>
      ok(
        api.GET('/v1/orgs/{orgId}/tasks', {
          params: { path: { orgId }, query: { ...query, cursor, limit } },
        }),
      ),
  };
}

/** What has a date and waits for the person who asks. */
export const myTaskPages = (orgId: string) => taskPages(orgId, { assignee: 'me', sort: 'due' }, 20);

interface Edit {
  change: UpdateTask;
  /** What the task looks like once this is done, for what the change itself does not say, such as a name. */
  look?: Partial<TaskDetail>;
}

/** Changes a task. Shows the new state at once, and takes it back if the server refuses. */
export function useEditTask(taskId: string) {
  const api = useApi();
  const { toasts } = useServices();
  const queryClient = useQueryClient();
  const { orgId, keys } = useOrg();
  const { show, confirm } = useTaskCache();
  const detail = keys.task(taskId).detail;
  return useMutation({
    // One at a time, so that a second change builds on the version that the first one made.
    scope: { id: `task ${taskId}` },
    mutationFn: async ({ change }: Edit) => {
      const task = queryClient.getQueryData<TaskDetail>(detail);
      return await ok(
        api.PATCH('/v1/orgs/{orgId}/tasks/{taskId}', {
          params: { path: { orgId, taskId }, header: ifVersion(task?.version ?? 0) },
          body: change,
        }),
      );
    },
    onMutate: async ({ change, look }) => {
      await queryClient.cancelQueries({ queryKey: detail });
      const task = queryClient.getQueryData<TaskDetail>(detail);
      if (!task) return;
      const { assigneeUserId: _, ...fields } = change;
      show({ ...task, ...withoutUndefined(fields), ...look });
    },
    onSuccess: confirm,
    onError: (error) => {
      toasts.bad(describeError(error));
      void queryClient.invalidateQueries({ queryKey: detail });
      void queryClient.invalidateQueries({ queryKey: keys.anyProject });
    },
  });
}

const withoutUndefined = <T extends object>(
  fields: T,
): Partial<{ [K in keyof T]: Exclude<T[K], undefined> }> =>
  Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== undefined)) as never;

/** Moves a task to another status, to the end of the column unless told otherwise. */
export function useMoveTask() {
  const api = useApi();
  const { toasts } = useServices();
  const queryClient = useQueryClient();
  const { orgId, keys } = useOrg();
  const { confirm, recount } = useTaskCache();
  return useMutation({
    mutationFn: ({
      taskId,
      statusId,
      beforeTaskId,
    }: {
      taskId: string;
      statusId: string;
      beforeTaskId?: string | null;
    }) =>
      ok(
        api.POST('/v1/orgs/{orgId}/tasks/{taskId}/move', {
          params: { path: { orgId, taskId } },
          body: { statusId, beforeTaskId: beforeTaskId ?? null },
        }),
      ),
    onSuccess: (task) => {
      confirm(task);
      recount(task.projectId);
    },
    onError: (error, { taskId }) => {
      toasts.bad(describeError(error));
      void queryClient.invalidateQueries({ queryKey: keys.task(taskId).detail });
      void queryClient.invalidateQueries({ queryKey: keys.anyProject });
    },
  });
}
