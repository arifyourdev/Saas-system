import { Injectable } from '@nestjs/common';
import {
  changesSchema,
  createTaskSchema,
  taskPriorities,
  type AcceptProposal,
  type Change,
  type ChangeLink,
  type Proposal,
} from '@saas/contracts';
import { sql } from 'kysely';
import { z } from 'zod';

import { CoreDb, type TenantTx } from '../../../platform/database/core-db.js';
import { AppError } from '../../../platform/errors/app-error.js';
import { appendEvent } from '../../../platform/events/event.js';
import type { OrgAccess, RunAccess } from '../../../platform/http/access.js';
import { requireInProject } from '../../access/index.js';
import { recordAudit } from '../../audit/index.js';
import { createMilestone } from '../../projects/index.js';
import { addBlockers, createTask, updateTask } from '../../tasks/index.js';
import { inOrder } from '../domain/changes.js';
import type { SuggestedUpdates, Suggestion } from '../domain/suggestion.js';
import { checkChanges, mentionedIn, toChanges } from './suggestions.js';

export const proposalDecided = 'ai.proposal_decided';
const affected = z.object({ id: z.uuid(), key: z.string(), title: z.string(), ref: z.string().optional() });
const outcomeSchema = z.object({ created: z.array(affected), updated: z.array(affected) });
type Outcome = z.infer<typeof outcomeSchema>;

/**
 * Changes that the assistant suggested. Making a proposal changes nothing. Accepting one makes the changes as the
 * person who accepts, through the same use cases and checks as if they had typed them.
 */
@Injectable()
export class Proposals {
  constructor(private readonly db: CoreDb) {}

  /** Called by the assistant. The same tool call always gives the same proposal. */
  async suggest(run: RunAccess, input: Suggestion | SuggestedUpdates): Promise<{ proposalId: string }> {
    const { orgId, userId } = run.access;
    return await this.db.tenant(run.access, async (tx) => {
      const find = () =>
        tx
          .selectFrom('ai_proposals')
          .select('id')
          .where('org_id', '=', orgId)
          .where('run_id', '=', run.runId)
          .where('request_key', '=', input.callId)
          .executeTakeFirst();
      const earlier = await find();
      if (earlier) return { proposalId: earlier.id };
      const { projectId, changes } = await toChanges(tx, run, input);
      await tx
        .insertInto('ai_proposals')
        .values({
          org_id: orgId,
          run_id: run.runId,
          project_id: projectId,
          requested_by: userId,
          request_key: input.callId,
          summary: input.summary,
          changes: JSON.stringify(changes),
        })
        .onConflict((conflict) => conflict.doNothing())
        .execute();
      const made = await find();
      if (!made) throw new Error('The proposal was not saved');
      return { proposalId: made.id };
    });
  }

  async read(access: OrgAccess, id: string): Promise<Proposal> {
    return await this.db.tenant(access, async (tx) => toProposal(tx, access, await readRow(tx, access, id)));
  }

  /** Makes the changes once, however often it is called. All of them or, if one is refused, none. */
  async accept(access: OrgAccess, id: string, { changes }: AcceptProposal): Promise<Proposal> {
    const { orgId, userId } = access;
    return await this.db.tenant(access, async (tx) => {
      const row = await readRow(tx, access, id, true);
      if (row.status === 'applied') return await toProposal(tx, access, row);
      requireOpen(row);
      await checkChanges(tx, orgId, row.project_id, changes);
      const outcome = await apply(tx, access, row.project_id, changes);
      await decide(tx, access, row, 'applied', outcome);
      await recordAudit(tx, {
        orgId,
        actorUserId: userId,
        action: 'ai_proposal.accepted',
        targetType: 'ai_proposal',
        targetId: id,
        metadata: {
          projectId: row.project_id,
          created: outcome.created.length,
          updated: outcome.updated.length,
          suggested: row.changes.length,
        },
      });
      return await toProposal(tx, access, await readRow(tx, access, id));
    });
  }

  async reject(access: OrgAccess, id: string): Promise<Proposal> {
    return await this.db.tenant(access, async (tx) => {
      const row = await readRow(tx, access, id, true);
      if (row.status !== 'rejected') {
        requireOpen(row);
        await decide(tx, access, row, 'rejected', null);
      }
      return await toProposal(tx, access, await readRow(tx, access, id));
    });
  }

  /** What the model reads about a decision, or null while there is none. */
  async describeDecision(
    orgId: string,
    id: string,
  ): Promise<{ runId: string; status: string; text: string } | null> {
    return await this.db.tenant({ orgId, userId: null }, async (tx) => {
      const row = await tx
        .selectFrom('ai_proposals')
        .select(['run_id', 'status', 'changes', 'outcome'])
        .where('org_id', '=', orgId)
        .where('id', '=', id)
        .executeTakeFirst();
      if (!row || row.status === 'pending') return null;
      const suggested = changesSchema.parse(row.changes).length;
      const outcome = row.outcome === null ? null : outcomeSchema.parse(row.outcome);
      return { runId: row.run_id, status: row.status, text: describe(row.status, suggested, outcome) };
    });
  }
}

function describe(status: string, suggested: number, outcome: Outcome | null): string {
  if (status === 'rejected') return 'The person rejected these suggestions. Nothing was changed.';
  if (!outcome) return 'Nobody decided about these suggestions in time. Nothing was changed.';
  const named = ({ key, title, ref }: z.infer<typeof affected>): string =>
    `- ${ref && ref !== key ? `${ref} is now ` : ''}${key} ${title}`;
  const parts = ['The person accepted, and these changes were made.'];
  if (outcome.created.length > 0) parts.push(`Created:\n${outcome.created.map(named).join('\n')}`);
  if (outcome.updated.length > 0) parts.push(`Changed:\n${outcome.updated.map(named).join('\n')}`);
  const left = suggested - outcome.created.length - outcome.updated.length;
  if (left > 0) parts.push(`The person left out ${left} of the ${suggested} suggestions.`);
  return parts.join('\n\n');
}

async function readRow(tx: TenantTx, access: OrgAccess, id: string, toDecide = false) {
  let query = tx
    .selectFrom('ai_proposals')
    .select([
      'id',
      'run_id',
      'project_id',
      'status',
      'summary',
      'changes',
      'outcome',
      'created_at',
      'expires_at',
    ])
    .select(sql<boolean>`expires_at <= now()`.as('late'))
    .where('org_id', '=', access.orgId)
    // Suggested to one person, in a conversation that only they can read.
    .where('requested_by', '=', access.userId)
    .where('id', '=', id);
  if (toDecide) query = query.forUpdate();
  const row = await query.executeTakeFirst();
  if (!row) throw new AppError('not_found');
  await requireInProject(tx, access, row.project_id, 'project.read');
  return { ...row, changes: changesSchema.parse(row.changes) };
}
type Row = Awaited<ReturnType<typeof readRow>>;

function requireOpen({ status, late }: Row): void {
  if (status === 'pending' && !late) return;
  throw new AppError(
    'rule_violated',
    status === 'pending' || status === 'expired'
      ? 'These suggestions are too old. Ask the assistant again'
      : 'You already decided about these suggestions',
  );
}

async function decide(
  tx: TenantTx,
  { orgId, userId }: OrgAccess,
  { id, run_id: runId }: Row,
  status: 'applied' | 'rejected',
  outcome: Outcome | null,
): Promise<void> {
  await tx
    .updateTable('ai_proposals')
    .set({
      status,
      decided_by: userId,
      decided_at: sql<Date>`now()`,
      outcome: outcome && JSON.stringify(outcome),
    })
    .where('org_id', '=', orgId)
    .where('id', '=', id)
    .execute();
  await appendEvent(tx, {
    type: proposalDecided,
    orgId,
    aggregateId: id,
    payload: { runId, status, recipientUserId: userId },
  });
}

/** Every change goes through the use case that a person's own click uses, with that person's rights. */
async function apply(
  tx: TenantTx,
  access: OrgAccess,
  projectId: string,
  changes: readonly Change[],
): Promise<Outcome> {
  const made = new Map<string, string>();
  const idOf = (link: ChangeLink | null): string | null =>
    link === null ? null : 'id' in link ? link.id : (made.get(link.ref) ?? null);
  const outcome: Outcome = { created: [], updated: [] };

  for (const { change, index } of inOrder(changes)) {
    await naming(index, async () => {
      if (change.type === 'create_milestone') {
        const { ref, name, description, dueDate } = change;
        const { id } = await createMilestone(tx, access, projectId, { name, description, dueDate });
        made.set(ref, id);
        outcome.created.push({ id, key: 'Milestone', title: name, ref });
        return;
      }
      if (change.type === 'update_task') {
        const { id, key, title } = await updateTask(
          tx,
          access,
          change.taskId,
          change.version,
          change.set,
          'ai',
        );
        outcome.updated.push({ id, key, title });
        return;
      }
      const { ref, description, priority, assigneeUserId, estimate, startDate, dueDate } = change;
      const input = createTaskSchema.parse({
        ...{ title: change.title, description, priority, assigneeUserId, estimate, startDate, dueDate },
        ...{ milestoneId: idOf(change.milestone), parentId: idOf(change.parent) },
      });
      const { id, key, title } = await createTask(tx, access, projectId, input, 'ai');
      made.set(ref, id);
      outcome.created.push({ id, key, title, ref });
    });
  }
  for (const { change, index } of inOrder(changes)) {
    if (change.type !== 'create_task' || change.after.length === 0) continue;
    const blockers = change.after.map((link) => idOf(link) ?? '');
    await naming(index, () => addBlockers(tx, access, made.get(change.ref) ?? '', blockers));
  }
  return outcome;
}

/** Says which of the changes was refused. */
async function naming(index: number, work: () => Promise<unknown>): Promise<void> {
  try {
    await work();
  } catch (error) {
    if (!(error instanceof AppError)) throw error;
    const message =
      error.code === 'version_conflict'
        ? 'Someone changed this task since it was suggested'
        : (error.detail ?? 'This change is not possible');
    throw new AppError(error.code, error.detail, [{ path: `changes.${index}`, message }]);
  }
}

async function toProposal(tx: TenantTx, access: OrgAccess, row: Row): Promise<Proposal> {
  const { taskIds, milestoneIds } = mentionedIn(row.changes);
  const tasks = await tx
    .selectFrom('tasks as t')
    .innerJoin('projects as p', (join) =>
      join.onRef('p.org_id', '=', 't.org_id').onRef('p.id', '=', 't.project_id'),
    )
    .leftJoin('identity.users as a', 'a.id', 't.assignee_user_id')
    .select(['t.id', 'p.key', 't.number', 't.title', 't.priority', 't.assignee_user_id', 'a.display_name'])
    .select(['t.estimate', 't.version'])
    .select([sql<string | null>`t.start_date::text`.as('start_date')])
    .select([sql<string | null>`t.due_date::text`.as('due_date')])
    .where('t.org_id', '=', access.orgId)
    .where('t.project_id', '=', row.project_id)
    .where('t.id', '=', sql<string>`any(${taskIds}::uuid[])`)
    .where('t.deleted_at', 'is', null)
    .execute();
  const milestones = await tx
    .selectFrom('milestones')
    .select(['id', 'name'])
    .where('org_id', '=', access.orgId)
    .where('project_id', '=', row.project_id)
    .where('id', '=', sql<string>`any(${milestoneIds}::uuid[])`)
    .execute();
  const people = await tx
    .selectFrom('identity.users')
    .select(['id as userId', 'display_name as displayName'])
    .where(
      'id',
      '=',
      sql<string>`any(${row.changes.flatMap((change) =>
        change.type === 'create_milestone'
          ? []
          : ((change.type === 'create_task' ? change.assigneeUserId : change.set.assigneeUserId) ?? []),
      )}::uuid[])`,
    )
    .execute();
  return {
    id: row.id,
    runId: row.run_id,
    projectId: row.project_id,
    status: row.late && row.status === 'pending' ? 'expired' : (row.status as Proposal['status']),
    summary: row.summary,
    changes: row.changes,
    tasks: tasks.map((task) => ({
      id: task.id,
      key: `${task.key}-${task.number}`,
      title: task.title,
      priority: taskPriorities[task.priority] ?? 'none',
      startDate: task.start_date,
      dueDate: task.due_date,
      assignee: task.assignee_user_id
        ? { userId: task.assignee_user_id, displayName: task.display_name ?? '' }
        : null,
      estimate: task.estimate === null ? null : Number(task.estimate),
      version: task.version,
    })),
    milestones,
    people,
    outcome: row.outcome === null ? null : outcomeSchema.parse(row.outcome),
    createdAt: row.created_at.toISOString(),
    expiresAt: row.expires_at.toISOString(),
  };
}
