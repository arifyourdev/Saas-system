'use client';

import type { Change, Person, Proposal } from '@saas/contracts';
import { Diamond, Pencil } from 'lucide-react';
import Link from 'next/link';
import { useState, type ReactNode } from 'react';

import { ok } from '@/api/client';
import { ApiError, describeError } from '@/api/problem';
import { useAction } from '@/api/use-action';
import { formatDay, formatMomentDay, formatNumber } from '@/lib/format';
import { Avatar } from '@/ui/avatar';
import { Badge } from '@/ui/badge';
import { Button, IconButton } from '@/ui/button';
import { CheckField } from '@/ui/field';
import { Loaded, Skeleton } from '@/ui/loaded';
import { Notice } from '@/ui/notice';
import { useOrg } from '../org/org-context';
import { DueDay, PriorityIcon, priorityNames } from '../tasks/bits';
import {
  chosenOf,
  describeChanges,
  groupsOf,
  nameOf,
  type Group,
  type NewMilestone,
  type NewTask,
  type TaskUpdate,
} from './changes';
import { useProposal } from './queries';
import { TaskEditor } from './task-editor';

interface ProposalViewProps {
  proposalId: string;
  conversationId: string;
  /** The run waits for the decision. Until it does, the buttons would answer that it is too early. */
  ready: boolean;
  /** The words above it. Reports use them as the summary too. */
  said: string;
}

/** Changes that the assistant suggests. Nothing of it happens until the person says so. */
export function ProposalView({ proposalId, said, ...rest }: ProposalViewProps) {
  const query = useProposal(proposalId);
  const summaryOf = ({ summary }: Proposal) => (said.includes(summary) ? null : summary);
  return (
    <Loaded query={query} skeleton={<Skeleton rows={3} />}>
      {(proposal) =>
        proposal.status === 'pending' ? (
          <Review key={proposal.id} proposal={proposal} summary={summaryOf(proposal)} {...rest} />
        ) : (
          <Decided proposal={proposal} summary={summaryOf(proposal)} />
        )
      }
    </Loaded>
  );
}

function Frame({ badge, children }: { badge: ReactNode; children: ReactNode }) {
  return (
    <section
      aria-label="Suggested changes"
      className="grid overflow-hidden rounded-lg border border-line bg-panel"
    >
      <header className="flex items-center justify-between gap-3 border-b border-line px-3 py-2 sm:px-4">
        <h2 className="font-semibold">Suggested changes</h2>
        {badge}
      </header>
      {children}
    </section>
  );
}

function Review({
  proposal,
  summary,
  conversationId,
  ready,
}: { proposal: Proposal; summary: string | null } & Pick<ProposalViewProps, 'conversationId' | 'ready'>) {
  const { orgId, me, keys } = useOrg();
  const [changes, setChanges] = useState(proposal.changes);
  const [leftOut, setLeftOut] = useState<ReadonlySet<string>>(new Set());
  const [editing, setEditing] = useState<string | null>(null);
  const [people, setPeople] = useState<Person[]>([]);

  // Someone changed the task since, so the suggestion rests on something that is not true any more.
  const outdated = new Set(
    changes.flatMap((change) =>
      change.type === 'update_task' &&
      proposal.tasks.find(({ id }) => id === change.taskId)?.version !== change.version
        ? [change.taskId]
        : [],
    ),
  );
  const chosen = chosenOf(changes, new Set([...leftOut, ...outdated]));
  const nameless = chosen.some((change) => change.type === 'create_task' && change.title.trim() === '');

  const path = { orgId, id: proposal.id };
  const stale = [keys.proposal(proposal.id), keys.conversation(conversationId)];
  const accept = useAction({
    run: (api, sent: Change[]) =>
      ok(
        api.POST('/v1/orgs/{orgId}/ai/proposals/{id}/accept', {
          params: { path },
          body: { changes: sent },
        }),
      ),
    stale: [...stale, keys.tasks, keys.anyTask, keys.project(proposal.projectId).all],
    quiet: true,
  });
  const reject = useAction({
    run: (api) => ok(api.POST('/v1/orgs/{orgId}/ai/proposals/{id}/reject', { params: { path } })),
    stale,
  });
  const busy = accept.isPending || reject.isPending;

  const row = (change: Change) => ({
    chosen: !leftOut.has(nameOf(change)),
    onChosen: (yes: boolean) => {
      const next = new Set(leftOut);
      if (yes) next.delete(nameOf(change));
      else next.add(nameOf(change));
      setLeftOut(next);
    },
  });
  const personOf = (userId: string | null) =>
    [...people, ...proposal.people, me].find((person) => person.userId === userId) ?? null;
  const updates = changes.filter((change) => change.type === 'update_task');

  return (
    <Frame badge={<Badge tone="brand">Waits for you</Badge>}>
      {summary ? <p className="px-3 pt-3 text-pretty sm:px-4">{summary}</p> : null}
      <div className="grid gap-1 py-2">
        {groupsOf(changes, proposal.milestones).map((group, index) => (
          <MilestoneGroup key={index} group={group} row={row}>
            {group.tasks.map(({ task, isSubtask }) => (
              <li key={task.ref} className={isSubtask ? 'pl-6.5' : undefined}>
                <NewTaskRow
                  task={task}
                  assignee={personOf(task.assigneeUserId)}
                  waitsFor={titlesOf(task, changes, proposal)}
                  editing={editing === task.ref}
                  onEdit={() => {
                    setEditing(editing === task.ref ? null : task.ref);
                  }}
                  {...row(task)}
                />
                {editing === task.ref ? (
                  <TaskEditor
                    task={task}
                    assignee={personOf(task.assigneeUserId)}
                    onChange={(edit, person) => {
                      setChanges(changes.map((one) => (one === task ? { ...task, ...edit } : one)));
                      if (person) setPeople([person, ...people]);
                    }}
                    onDone={() => {
                      setEditing(null);
                    }}
                  />
                ) : null}
              </li>
            ))}
          </MilestoneGroup>
        ))}
        {updates.length > 0 ? (
          <ul className="grid">
            {updates.map((update) => (
              <UpdateRow
                key={update.taskId}
                update={update}
                proposal={proposal}
                outdated={outdated.has(update.taskId)}
                {...row(update)}
              />
            ))}
          </ul>
        ) : null}
      </div>
      <footer className="grid gap-3 border-t border-line p-3 sm:px-4">
        {accept.error ? (
          <Notice tone="bad" announce>
            {describeRefusal(accept.error, accept.variables, proposal)}
          </Notice>
        ) : null}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            look="primary"
            pending={accept.isPending}
            disabled={!ready || busy || chosen.length === 0 || nameless}
            onClick={() => {
              accept.mutate(chosen);
            }}
          >
            {chosen.length === 0 ? 'Nothing is chosen' : describeChanges(chosen)}
          </Button>
          <Button
            pending={reject.isPending}
            disabled={!ready || busy}
            onClick={() => {
              reject.mutate();
            }}
          >
            Reject all
          </Button>
          <p className="text-[0.8125rem] text-ink-soft">
            {nameless ? 'A task needs a title.' : `Open until ${formatMomentDay(proposal.expiresAt)}.`}
          </p>
        </div>
      </footer>
    </Frame>
  );
}

interface Choice {
  chosen: boolean;
  onChosen: (chosen: boolean) => void;
}

function MilestoneGroup({
  group: { milestone, tasks },
  row,
  children,
}: {
  group: Group;
  row: (change: NewMilestone) => Choice;
  children: ReactNode;
}) {
  const name = milestone === null ? null : typeof milestone === 'string' ? milestone : milestone.name;
  return (
    <div className="grid">
      {name === null || milestone === null ? null : typeof milestone === 'string' ? (
        <p className="flex items-center gap-2 px-3 py-1.5 font-medium sm:px-4">
          <Diamond aria-hidden className="size-4 text-ink-soft" />
          {name}
        </p>
      ) : (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 px-3 py-1.5 font-medium sm:px-4">
          <CheckField
            name={milestone.ref}
            label={`Milestone: ${name}`}
            checked={row(milestone).chosen}
            onCheckedChange={row(milestone).onChosen}
          />
          {milestone.dueDate ? <DueDay day={milestone.dueDate} /> : null}
        </div>
      )}
      {tasks.length > 0 ? <ul className={name === null ? 'grid' : 'grid pl-6.5'}>{children}</ul> : null}
    </div>
  );
}

interface NewTaskRowProps extends Choice {
  task: NewTask;
  assignee: Person | null;
  waitsFor: string[];
  editing: boolean;
  onEdit: () => void;
}

function NewTaskRow({ task, assignee, waitsFor, editing, onEdit, chosen, onChosen }: NewTaskRowProps) {
  return (
    <div className="flex items-start gap-x-3 px-3 py-1.5 sm:px-4">
      <div className="grid min-w-0 flex-1 gap-0.5 pt-1">
        <CheckField
          name={task.ref}
          label={task.title || 'No title'}
          checked={chosen}
          onCheckedChange={onChosen}
        />
        {task.description ? (
          <p className="line-clamp-2 pl-6.5 text-[0.8125rem] text-ink-soft">{task.description}</p>
        ) : null}
        {waitsFor.length > 0 ? (
          <p className="pl-6.5 text-[0.8125rem] text-ink-soft">After {waitsFor.join(', ')}</p>
        ) : null}
      </div>
      <div className="flex shrink-0 items-center gap-2.5">
        {task.dueDate ? <DueDay day={task.dueDate} /> : null}
        {task.priority === 'none' ? null : <PriorityIcon priority={task.priority} alone />}
        {assignee ? <Avatar person={assignee} alone /> : null}
        <IconButton label={`Edit ${task.title}`} aria-expanded={editing} onClick={onEdit}>
          <Pencil />
        </IconButton>
      </div>
    </div>
  );
}

/** What has to be finished before, by name. */
function titlesOf(task: NewTask, changes: Change[], { tasks }: Proposal): string[] {
  return task.after.flatMap((link) => {
    if ('id' in link) return tasks.find(({ id }) => id === link.id)?.key ?? [];
    const before = changes.find((change) => change.type === 'create_task' && change.ref === link.ref);
    return before?.type === 'create_task' ? before.title : [];
  });
}

interface UpdateRowProps extends Choice {
  update: TaskUpdate;
  proposal: Proposal;
  outdated: boolean;
}

function UpdateRow({ update, proposal, outdated, chosen, onChosen }: UpdateRowProps) {
  const { orgId } = useOrg();
  const task = proposal.tasks.find(({ id }) => id === update.taskId);
  return (
    <li className="grid gap-0.5 px-3 py-1.5 sm:px-4">
      <div className="flex flex-wrap items-start gap-x-4 gap-y-1">
        <div className="min-w-0 flex-1 basis-56">
          <CheckField
            name={update.taskId}
            label={task ? `${task.key} ${task.title}` : 'A task that was deleted'}
            checked={chosen && !outdated}
            disabled={outdated}
            onCheckedChange={onChosen}
          />
        </div>
        <ul className="flex flex-wrap gap-x-4 gap-y-0.5 pl-6.5 text-[0.8125rem] sm:pl-0">
          {describeSet(update, proposal).map(({ name, before, after }) => (
            <li key={name}>
              <span className="text-ink-soft">
                {name}: {before} <span aria-label="to">→</span>{' '}
              </span>
              <strong className="font-medium">{after}</strong>
            </li>
          ))}
        </ul>
      </div>
      <p className="pl-6.5 text-[0.8125rem] text-pretty text-ink-soft">
        {outdated ? (
          <>
            {task ? (
              <Link
                href={`/orgs/${orgId}/tasks/${task.id}`}
                className="font-medium text-brand-ink hover:underline"
              >
                Someone changed this task
              </Link>
            ) : (
              'Someone changed this task'
            )}{' '}
            since, so it stays as it is.
          </>
        ) : (
          update.reason
        )}
      </p>
    </li>
  );
}

function describeSet({ taskId, set }: TaskUpdate, { tasks, people }: Proposal) {
  const task = tasks.find(({ id }) => id === taskId);
  const day = (value: string | null | undefined) => (value ? formatDay(value) : 'none');
  const number = (value: number | null | undefined) => (value == null ? 'none' : formatNumber(value));
  const list: { name: string; before: string; after: string }[] = [];
  if (set.priority !== undefined) {
    list.push({
      name: 'Priority',
      before: task ? priorityNames[task.priority] : '',
      after: priorityNames[set.priority],
    });
  }
  if (set.startDate !== undefined)
    list.push({ name: 'Start', before: day(task?.startDate), after: day(set.startDate) });
  if (set.dueDate !== undefined)
    list.push({ name: 'Due', before: day(task?.dueDate), after: day(set.dueDate) });
  if (set.assigneeUserId !== undefined) {
    const after = people.find(({ userId }) => userId === set.assigneeUserId)?.displayName ?? 'Nobody';
    list.push({ name: 'Assignee', before: task?.assignee?.displayName ?? 'Nobody', after });
  }
  if (set.estimate !== undefined)
    list.push({ name: 'Estimate', before: number(task?.estimate), after: number(set.estimate) });
  return list;
}

/** The server names the change that it refused by its place in the list that was sent. What is chosen now can differ. */
function describeRefusal(error: Error, sent: Change[], { tasks }: Proposal): string {
  const [problem] = error instanceof ApiError ? (error.problem.errors ?? []) : [];
  const change = sent[Number(/^changes\.(\d+)/.exec(problem?.path ?? '')?.[1])];
  if (!problem || !change) return describeError(error);
  const about =
    change.type === 'create_milestone'
      ? change.name
      : change.type === 'create_task'
        ? change.title
        : (tasks.find(({ id }) => id === change.taskId)?.key ?? 'A task');
  return `Nothing was changed. ${about}: ${problem.message}.`;
}

const endings = {
  pending: { name: 'Waits for you', tone: 'brand' },
  applied: { name: 'Accepted', tone: 'good' },
  rejected: { name: 'Rejected', tone: 'neutral' },
  expired: { name: 'Expired', tone: 'neutral' },
} as const;

function Decided({ proposal, summary }: { proposal: Proposal; summary: string | null }) {
  const { orgId } = useOrg();
  const { status, outcome, projectId } = proposal;
  const { name, tone } = endings[status];
  const project = `/orgs/${orgId}/projects/${projectId}`;
  // Milestones have no key of their own and no page of their own.
  const pathOf = ({ id, key }: { id: string; key: string }) =>
    key === 'Milestone' ? `${project}/milestones` : `/orgs/${orgId}/tasks/${id}`;
  const lists = [
    { title: 'Added', items: outcome?.created ?? [] },
    { title: 'Changed', items: outcome?.updated ?? [] },
  ].filter(({ items }) => items.length > 0);
  return (
    <Frame badge={<Badge tone={tone}>{name}</Badge>}>
      <div className="grid gap-3 p-3 sm:px-4">
        {summary ? <p className="text-pretty">{summary}</p> : null}
        {lists.map(({ title, items }) => (
          <div key={title} className="grid gap-1">
            <h3 className="text-[0.8125rem] font-medium text-ink-soft">{title}</h3>
            <ul className="grid gap-1">
              {items.map((item) => (
                <li key={item.id} className="flex gap-2">
                  <Link
                    href={pathOf(item)}
                    className="min-w-0 truncate font-medium text-brand-ink hover:underline"
                  >
                    {item.key} {item.title}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
        {status === 'applied' ? null : (
          <p className="text-ink-soft">
            {status === 'rejected'
              ? 'You rejected these suggestions. Nothing was changed.'
              : 'Nobody decided about these suggestions in time. Nothing was changed. Ask again for new ones.'}
          </p>
        )}
      </div>
    </Frame>
  );
}
