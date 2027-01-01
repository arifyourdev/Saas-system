'use client';

import { noop, useQueryClient } from '@tanstack/react-query';
import { useParams, usePathname, useSearchParams } from 'next/navigation';
import { useEffect, useEffectEvent } from 'react';

import { listQuery } from '@/api/use-list';
import { useApi } from '@/services';
import { boardQuery } from '../board/query';
import { projectQuery } from '../projects/queries';
import { readFilters } from '../tasks/filters';
import { myTaskPages, taskPages, taskQuery } from '../tasks/queries';

/**
 * Asks at once for what the page at this address shows first, because the address says it already. Otherwise the page
 * would wait for the organization, then for the project and then for the board, and each time for the way there and back.
 */
export function useHeadStart(orgId: string): void {
  const api = useApi();
  const queryClient = useQueryClient();
  const { projectId, taskId } = useParams<{ projectId?: string; taskId?: string }>();
  const params = useSearchParams();
  const path = usePathname();

  const start = useEffectEvent(() => {
    // Only what was never read: a page itself reads again what is old. It also says so if something fails.
    const once = { staleTime: 'static' } as const;
    const early = (answer: Promise<unknown>) => void answer.catch(noop);
    const tasks = ({ key, read }: ReturnType<typeof taskPages>) => {
      early(queryClient.infiniteQuery({ ...listQuery(api, key, read), ...once }));
    };

    if (path === `/orgs/${orgId}`) tasks(myTaskPages(orgId));
    if (taskId) early(queryClient.query({ ...taskQuery(api, orgId, taskId), ...once }));
    if (!projectId) return;
    early(queryClient.query({ ...projectQuery(api, orgId, projectId), ...once }));
    const filters = readFilters(params);
    if (path.endsWith('/board')) {
      early(queryClient.query({ ...boardQuery(api, orgId, projectId, filters), ...once }));
    }
    if (path.endsWith('/list')) tasks(taskPages(orgId, { ...filters, projectId }));
  });
  useEffect(() => {
    start();
  }, [path]);
}
