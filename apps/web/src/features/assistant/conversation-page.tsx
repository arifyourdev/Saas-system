'use client';

import type { ConversationDetail } from '@saas/contracts';
import { ArrowLeft, Trash2 } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useEffect, useRef } from 'react';

import { ok } from '@/api/client';
import { useAction } from '@/api/use-action';
import { IconButton } from '@/ui/button';
import { Confirm, useOpen } from '@/ui/dialog';
import { Loaded, Skeleton } from '@/ui/loaded';
import { Title } from '@/ui/title';
import { useOrg } from '../org/org-context';
import { useFirstProjects } from '../projects/queries';
import { Composer } from './composer';
import { useConversation, useStart } from './queries';
import { describeProgress, isActive } from './run-text';
import { RunView } from './run-view';

export function ConversationPage({ conversationId }: { conversationId: string }) {
  const query = useConversation(conversationId);
  return (
    <Loaded
      query={query}
      skeleton={
        <div className="grid max-w-3xl gap-6 p-6">
          <Title />
          <Skeleton className="h-8" />
          <Skeleton rows={6} />
        </div>
      }
    >
      {(conversation) => <Thread key={conversation.id} conversation={conversation} />}
    </Loaded>
  );
}

function Thread({ conversation }: { conversation: ConversationDetail }) {
  const { orgId, keys } = useOrg();
  const projects = useFirstProjects();
  const { id, title, runs } = conversation;
  const last = runs.at(-1);
  const active = last !== undefined && isActive(last);
  const newest = useFollowing(
    active ? `${last.id}/${last.steps.length}/${last.draft.length}` : null,
    runs.length > 1,
  );
  const nameOf = (projectId: string | null) =>
    projects.data?.find((project) => project.id === projectId)?.name;

  const ask = useStart();
  const stop = useAction({
    run: (api, runId: string) =>
      ok(api.POST('/v1/orgs/{orgId}/ai/runs/{id}/cancel', { params: { path: { orgId, id: runId } } })),
    stale: [keys.conversation(id)],
  });
  const blocked =
    last?.status === 'awaiting_approval'
      ? 'Accept or reject the suggestions first.'
      : last?.error === 'conversation_full'
        ? 'This conversation is too long to go on.'
        : null;
  return (
    <div className="flex min-h-[calc(100dvh-3.25rem)] w-full max-w-3xl flex-col px-4 sm:px-6">
      <Title text={title} />
      <header className="flex items-start gap-3 pt-6 pb-4">
        <div className="grid min-w-0 flex-1 gap-1">
          <Link
            href={`/orgs/${orgId}/assistant`}
            className="flex w-fit items-center gap-1 text-[0.8125rem] font-medium text-brand-ink hover:underline lg:hidden"
          >
            <ArrowLeft aria-hidden className="size-3.5" />
            Assistant
          </Link>
          <h1 className="line-clamp-2 text-xl font-semibold tracking-tight wrap-anywhere">{title}</h1>
        </div>
        <Delete conversationId={id} />
      </header>
      <div className="grid flex-1 content-start gap-8 pb-6">
        {runs.map((run) => (
          <div key={run.id} ref={run === last ? newest : undefined} className="scroll-mt-18">
            <RunView run={run} conversationId={id} projectName={nameOf(run.projectId)} />
          </div>
        ))}
      </div>
      <p role="status" className="sr-only">
        {active
          ? describeProgress(last)
          : last?.status === 'awaiting_approval'
            ? 'Suggestions wait for your decision'
            : last?.status === 'succeeded'
              ? 'The answer is ready'
              : null}
      </p>
      <div className="sticky bottom-0 z-10 border-t border-line bg-page py-3">
        {blocked ? (
          <p className="text-ink-soft">{blocked}</p>
        ) : (
          <Composer
            draftName={`assistant/${orgId}/${id}`}
            label="Ask something else"
            placeholder="Ask something else"
            pending={ask.isPending}
            onStop={
              active
                ? () => {
                    stop.mutate(last.id);
                  }
                : null
            }
            stopping={!stop.isError && stop.variables === last?.id}
            onSend={(text, clear) => {
              ask.mutate({ feature: 'chat', conversationId: id, text }, { onSuccess: clear });
            }}
          >
            Answers can be wrong. Check what matters.
          </Composer>
        )}
      </div>
    </div>
  );
}

/**
 * Keeps the words in sight while they are written, unless the person scrolled up to read something. `news` changes with
 * every word, and is null when nothing is written. A finished conversation opens at its last question.
 */
function useFollowing(news: string | null, isLong: boolean) {
  const newest = useRef<HTMLDivElement>(null);
  const follows = useRef(true);
  const opensAtEnd = useRef(isLong && news === null);
  useEffect(() => {
    const look = () => {
      const { scrollHeight, clientHeight, scrollTop } = document.documentElement;
      follows.current = scrollHeight - clientHeight - scrollTop < 160;
    };
    window.addEventListener('scroll', look, { passive: true });
    return () => {
      window.removeEventListener('scroll', look);
    };
  }, []);
  useEffect(() => {
    if (opensAtEnd.current) newest.current?.scrollIntoView();
  }, []);
  useEffect(() => {
    if (news !== null && follows.current) window.scrollTo({ top: document.documentElement.scrollHeight });
  }, [news]);
  return newest;
}

function Delete({ conversationId }: { conversationId: string }) {
  const { orgId, keys } = useOrg();
  const router = useRouter();
  const removing = useOpen();
  const remove = useAction({
    run: (api) =>
      ok(
        api.DELETE('/v1/orgs/{orgId}/ai/conversations/{id}', {
          params: { path: { orgId, id: conversationId } },
        }),
      ),
    stale: [[...keys.conversations, 'list'], keys.assistant],
    done: 'The conversation is deleted',
    onDone: () => {
      router.replace(`/orgs/${orgId}/assistant`);
    },
  });
  return (
    <>
      <IconButton label="Delete conversation" onClick={removing.show}>
        <Trash2 />
      </IconButton>
      <Confirm
        {...removing}
        title="Delete this conversation?"
        confirmLabel="Delete conversation"
        danger
        pending={remove.isPending}
        onConfirm={() => {
          remove.mutate();
        }}
      >
        <p>
          What you asked and the answers are gone. Tasks that came out of it stay, and suggestions that you
          have not accepted are dropped.
        </p>
      </Confirm>
    </>
  );
}
