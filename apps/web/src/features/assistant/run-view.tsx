'use client';

import type { AiRun, AiSource, StartRun } from '@saas/contracts';
import { Copy, FileText, FolderKanban, ListPlus, MessageSquare, RotateCcw, SquareCheck } from 'lucide-react';
import Link from 'next/link';
import { useCallback, useState } from 'react';

import { useServices } from '@/services';
import { plural } from '@/lib/format';
import { Button } from '@/ui/button';
import { Notice } from '@/ui/notice';
import { Spinner } from '@/ui/spinner';
import { useOrg } from '../org/org-context';
import { Answer } from './answer';
import { ProposalView } from './proposal-view';
import { useStart } from './queries';
import { RequestDialog } from './requests';
import {
  canTryAgain,
  describeProgress,
  describeRunError,
  describeSteps,
  featureNames,
  isActive,
} from './run-text';

/** One question and everything that came of it. */
export function RunView({
  run,
  conversationId,
  projectName,
}: {
  run: AiRun;
  conversationId: string;
  projectName: string | undefined;
}) {
  const { orgId } = useOrg();
  const pathOf = useCallback((source: AiSource) => sourcePath(orgId, source), [orgId]);
  const active = isActive(run);
  // After a decision it goes on writing below what it said before.
  const text = [run.answer?.text, active ? run.draft : ''].filter(Boolean).join('\n\n');
  const sources = run.answer?.sources ?? [];
  return (
    <article className="grid gap-4" aria-label={featureNames[run.feature]}>
      <Question run={run} projectName={projectName} />
      {text ? <Answer text={text} sources={sources} pathOf={pathOf} /> : null}
      {sources.length > 0 ? <Sources sources={sources} pathOf={pathOf} /> : null}
      {run.proposalIds.map((proposalId) => (
        <ProposalView
          key={proposalId}
          proposalId={proposalId}
          conversationId={conversationId}
          ready={run.status === 'awaiting_approval'}
          said={text}
        />
      ))}
      {active ? (
        <p className="flex items-center gap-2 text-ink-soft">
          <Spinner />
          {describeProgress(run)}…
        </p>
      ) : (
        <Outcome run={run} conversationId={conversationId} text={text} />
      )}
    </article>
  );
}

const longQuestion = 600;

function Question({ run, projectName }: { run: AiRun; projectName: string | undefined }) {
  const { question, feature } = run;
  const [whole, setWhole] = useState(false);
  const isTalk = feature === 'chat' || feature === 'search';
  const isLong = question.length > longQuestion;
  const about = projectName === undefined ? '' : `: ${projectName}`;
  return (
    <div className="ml-auto grid w-fit max-w-[min(100%,36rem)] gap-1 rounded-lg bg-hover px-3.5 py-2.5">
      {isTalk ? null : <p className="font-medium">{`${featureNames[feature]}${about}`}</p>}
      {question ? (
        <p className="whitespace-pre-wrap wrap-anywhere">
          {isLong && !whole ? `${question.slice(0, longQuestion).trimEnd()}…` : question}
        </p>
      ) : null}
      {isLong ? (
        <button
          type="button"
          className="w-fit text-[0.8125rem] font-medium text-brand-ink hover:underline"
          onClick={() => {
            setWhole(!whole);
          }}
        >
          {whole ? 'Show less' : 'Show all'}
        </button>
      ) : null}
    </div>
  );
}

const sourceIcons = {
  project: FolderKanban,
  task: SquareCheck,
  comment: MessageSquare,
  attachment: FileText,
};

export function sourcePath(orgId: string, { projectId, taskId }: AiSource): string {
  return taskId ? `/orgs/${orgId}/tasks/${taskId}` : `/orgs/${orgId}/projects/${projectId}`;
}

function Sources({ sources, pathOf }: { sources: AiSource[]; pathOf: (source: AiSource) => string }) {
  return (
    <section aria-label="Sources" className="grid gap-1.5">
      <h2 className="text-[0.8125rem] font-medium text-ink-soft">Sources</h2>
      <ol className="grid gap-1.5">
        {sources.map((source, index) => {
          const Icon = sourceIcons[source.type];
          return (
            <li
              key={`${source.type}/${source.id}`}
              className="grid grid-cols-[1.25rem_minmax(0,1fr)] gap-x-2 text-[0.8125rem]"
            >
              <span className="text-right text-ink-soft tabular-nums">{index + 1}.</span>
              <div className="grid gap-0.5">
                <Link
                  href={pathOf(source)}
                  className="flex w-fit max-w-full items-center gap-1.5 font-medium text-brand-ink hover:underline"
                >
                  <Icon aria-hidden className="size-3.5 shrink-0" />
                  <span className="truncate">{source.title}</span>
                </Link>
                <q className="line-clamp-2 text-ink-soft">{source.quote}</q>
              </div>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

interface OutcomeProps {
  run: AiRun;
  conversationId: string;
  text: string;
}

/** What went wrong, what it looked at and used, and what can be done next. */
function Outcome({ run, conversationId, text }: OutcomeProps) {
  const { toasts } = useServices();
  const again = useStart();
  const [making, setMaking] = useState(false);
  const steps = describeSteps(run.steps);
  const repeat = repeatOf(run, conversationId);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(text);
      toasts.good('Copied');
    } catch {
      toasts.bad('Your browser did not allow copying. Select the text instead.');
    }
  };
  return (
    <>
      {run.status === 'failed' ? (
        <Notice
          tone={run.error === 'refused' || run.error === 'limit_reached' ? 'warn' : 'bad'}
          action={
            repeat && canTryAgain(run.error) ? (
              <Button
                size="sm"
                pending={again.isPending}
                onClick={() => {
                  again.mutate(repeat);
                }}
              >
                <RotateCcw aria-hidden />
                Try again
              </Button>
            ) : null
          }
        >
          {describeRunError(run.error ?? 'internal')}
        </Notice>
      ) : null}
      {run.status === 'cancelled' ? <p className="text-ink-soft">This was stopped.</p> : null}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2 text-[0.8125rem] text-ink-soft">
        <p className="min-w-0 flex-1 basis-60">
          {steps ? `${steps}. ` : ''}
          {plural(run.credits, 'AI credit')} used.
        </p>
        {run.feature === 'summary' && run.status === 'succeeded' && text ? (
          <Button
            size="sm"
            onClick={() => {
              setMaking(true);
            }}
          >
            <ListPlus aria-hidden />
            Make tasks from this
          </Button>
        ) : null}
        {text ? (
          <Button size="sm" look="quiet" onClick={() => void copy()}>
            <Copy aria-hidden />
            Copy
          </Button>
        ) : null}
      </div>
      <RequestDialog
        request={making ? 'task_generation' : null}
        projectId={run.projectId ?? undefined}
        text={text}
        onClose={() => {
          setMaking(false);
        }}
      />
    </>
  );
}

/** The same request once more. A report is left out, because its period is not known here. */
function repeatOf(run: AiRun, conversationId: string): StartRun | null {
  const { feature, projectId, question: text } = run;
  switch (feature) {
    case 'chat':
      return { feature, conversationId, text };
    case 'search':
    case 'summary':
      return { feature, text, ...(projectId && { projectId }) };
    case 'planning':
    case 'task_generation':
      return projectId ? { feature, projectId, text } : null;
    case 'prioritization':
    case 'delay_analysis':
      return projectId ? { feature, projectId } : null;
    case 'next_actions':
      return { feature };
    case 'progress_report':
      return null;
  }
}
