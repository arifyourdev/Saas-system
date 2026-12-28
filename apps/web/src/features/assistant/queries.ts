'use client';

import type { AiRun, Proposal, StartRun } from '@saas/contracts';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';

import { ok } from '@/api/client';
import { useAction } from '@/api/use-action';
import { useList } from '@/api/use-list';
import { useApi } from '@/services';
import { useOrg } from '../org/org-context';
import { isActive } from './run-text';

/** Whether there is an assistant here, and the credits left. */
export function useAssistant() {
  const api = useApi();
  const { orgId, can, keys } = useOrg();
  return useQuery({
    queryKey: keys.assistant,
    queryFn: () => ok(api.GET('/v1/orgs/{orgId}/ai', { params: { path: { orgId } } })),
    enabled: can('ai.use'),
    staleTime: 60_000,
  });
}

/** Whether to offer it. Nothing is offered that would only answer that it is turned off. */
export function useCanAsk(): boolean {
  const { data } = useAssistant();
  return data !== undefined && data.available && data.enabled;
}

export function useConversations() {
  const { orgId, keys } = useOrg();
  return useList([...keys.conversations, 'list'], (api, cursor) =>
    ok(
      api.GET('/v1/orgs/{orgId}/ai/conversations', {
        params: { path: { orgId }, query: { cursor, limit: 30 } },
      }),
    ),
  );
}

const whileWritingMs = 2_000;

export function useConversation(conversationId: string) {
  const api = useApi();
  const { orgId, keys } = useOrg();
  const queryClient = useQueryClient();
  const isDecided = (proposalId: string) => {
    const proposal = queryClient.getQueryData<Proposal>(keys.proposal(proposalId));
    return proposal !== undefined && proposal.status !== 'pending';
  };
  /** Hints tell when the status changes. The words that are being written only come by asking. */
  const goesOn = (run: AiRun | undefined) =>
    run !== undefined &&
    (isActive(run) || (run.status === 'awaiting_approval' && run.proposalIds.every(isDecided)));
  return useQuery({
    queryKey: keys.conversation(conversationId),
    queryFn: () =>
      ok(
        api.GET('/v1/orgs/{orgId}/ai/conversations/{id}', {
          params: { path: { orgId, id: conversationId } },
        }),
      ),
    refetchInterval: ({ state }) => (goesOn(state.data?.runs.at(-1)) ? whileWritingMs : false),
  });
}

export function useProposal(proposalId: string) {
  const api = useApi();
  const { orgId, keys } = useOrg();
  return useQuery({
    queryKey: keys.proposal(proposalId),
    queryFn: () =>
      ok(api.GET('/v1/orgs/{orgId}/ai/proposals/{id}', { params: { path: { orgId, id: proposalId } } })),
  });
}

/** Asks for something and goes to the conversation where the answer appears. */
export function useStart({ quiet = false, onDone }: { quiet?: boolean; onDone?: () => void } = {}) {
  const { orgId, keys } = useOrg();
  const router = useRouter();
  return useAction({
    run: (api, body: StartRun) =>
      ok(api.POST('/v1/orgs/{orgId}/ai/runs', { params: { path: { orgId } }, body })),
    stale: [keys.conversations, keys.assistant],
    onDone: ({ conversationId }) => {
      onDone?.();
      router.push(`/orgs/${orgId}/assistant/${conversationId}`);
    },
    quiet,
  });
}
