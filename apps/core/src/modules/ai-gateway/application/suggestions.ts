import { changesSchema, type Change, type ChangeLink } from '@saas/contracts';
import { sql } from 'kysely';

import type { TenantTx } from '../../../platform/database/core-db.js';
import { AppError, type FieldError } from '../../../platform/errors/app-error.js';
import type { RunAccess } from '../../../platform/http/access.js';
import { requireInProject, visibleProject, whoCanOpen } from '../../access/index.js';
import { problemsIn } from '../domain/changes.js';
import { taskKeyPattern, type SuggestedUpdates, type Suggestion } from '../domain/suggestion.js';

/**
 * The project with this key, if this person can see it. A run about one project gets no other, however the model was
 * talked into asking for it.
 */
export async function findProject(
  tx: TenantTx,
  { access, projectId }: RunAccess,
  key: string,
): Promise<{ id: string; key: string }> {
  const project = await tx
    .selectFrom('projects as p')
    .select(['p.id', 'p.key'])
    .where('p.org_id', '=', access.orgId)
    .where('p.key', '=', key.toUpperCase())
    .where('p.deleted_at', 'is', null)
    .where(visibleProject(access))
    .executeTakeFirst();
  if (!project) throw new AppError('not_found', `There is no project ${key}`);
  if (projectId !== null && project.id !== projectId) {
    throw new AppError('forbidden', 'This request is about another project');
  }
  return project;
}

/** Turns what the model wrote into changes that the core can make, or says what is wrong with it. */
export async function toChanges(
  tx: TenantTx,
  run: RunAccess,
  suggestion: Suggestion | SuggestedUpdates,
): Promise<{ projectId: string; changes: Change[] }> {
  const { access } = run;
  const project = await findProject(tx, run, suggestion.project);
  const { tasks: newTasks = [], milestones = [] } = 'tasks' in suggestion ? suggestion : {};
  const updates = 'updates' in suggestion ? suggestion.updates : [];

  const mine = await requireInProject(
    tx,
    access,
    project.id,
    updates.length > 0 ? 'task.update' : 'task.create',
  );
  const assignees = [...newTasks, ...updates].flatMap((one) => one.assigneeId ?? []);
  if (milestones.length > 0 && !mine.has('milestone.manage')) {
    throw new AppError('forbidden', 'This person may not create milestones here');
  }
  if (assignees.length > 0 && !mine.has('task.assign')) {
    throw new AppError('forbidden', 'This person may not assign tasks here');
  }

  const refs = new Set([...newTasks, ...milestones].map(({ ref }) => ref));
  const mentioned = [
    ...newTasks.flatMap(({ parent, after }) => [parent, ...after]),
    ...updates.map((u) => u.task),
  ];
  const existing = await readByKey(tx, access.orgId, project, mentioned);
  const readers = await whoCanOpen(tx, access.orgId, project.id, [...new Set(assignees)]);
  const problems: FieldError[] = [];

  const toTask = (text: string, path: string): ChangeLink => {
    if (refs.has(text)) return { ref: text };
    const found = existing.get(text.toUpperCase());
    if (!found) problems.push({ path, message: `There is no task "${text}" in ${project.key}` });
    return { id: found?.id ?? '' };
  };
  const checkPerson = (userId: string | null, path: string): void => {
    if (userId && !readers.has(userId))
      problems.push({ path, message: 'This person cannot open the project' });
  };

  const changes: unknown[] = [
    ...milestones.map((milestone) => ({ type: 'create_milestone', ...milestone })),
    ...newTasks.map(({ assigneeId, milestone, parent, after, ...task }, index) => {
      const at = `tasks.${index}`;
      checkPerson(assigneeId, `${at}.assigneeId`);
      return {
        type: 'create_task',
        ...task,
        assigneeUserId: assigneeId,
        milestone: milestone === null ? null : refs.has(milestone) ? { ref: milestone } : { id: milestone },
        parent: parent === null ? null : toTask(parent, `${at}.parent`),
        after: after.map((one) => toTask(one, `${at}.after`)),
      };
    }),
    ...updates.map(({ task, reason, assigneeId, ...fields }, index) => {
      const found = existing.get(task.toUpperCase());
      if (!found) problems.push({ path: `updates.${index}.task`, message: `There is no task "${task}"` });
      checkPerson(assigneeId, `updates.${index}.assigneeId`);
      const set = Object.fromEntries(Object.entries(fields).filter(([, value]) => value !== null));
      return {
        type: 'update_task',
        taskId: found?.id,
        version: found?.version,
        set: { ...set, ...(assigneeId && { assigneeUserId: assigneeId }) },
        reason,
      };
    }),
  ];
  if (problems.length > 0) throw invalid(problems);

  const parsed = changesSchema.safeParse(changes);
  if (!parsed.success) {
    throw invalid(parsed.error.issues.map(({ path, message }) => ({ path: path.join('.'), message })));
  }
  await checkChanges(tx, access.orgId, project.id, parsed.data);
  return { projectId: project.id, changes: parsed.data };
}

const invalid = (problems: FieldError[]): AppError =>
  new AppError('validation_failed', 'These suggestions cannot be used as they are', problems.slice(0, 20));

/** Checks that the changes fit together and that what they mention exists in this project. */
export async function checkChanges(
  tx: TenantTx,
  orgId: string,
  projectId: string,
  changes: readonly Change[],
): Promise<void> {
  const problems = problemsIn(changes);
  const { taskIds, milestoneIds } = mentionedIn(changes);
  const tasks = await tx
    .selectFrom('tasks')
    .select('id')
    .where('org_id', '=', orgId)
    .where('project_id', '=', projectId)
    .where('id', '=', sql<string>`any(${taskIds}::uuid[])`)
    .where('deleted_at', 'is', null)
    .execute();
  const milestones = await tx
    .selectFrom('milestones')
    .select('id')
    .where('org_id', '=', orgId)
    .where('project_id', '=', projectId)
    .where('id', '=', sql<string>`any(${milestoneIds}::uuid[])`)
    .execute();
  const known = new Set([...tasks, ...milestones].map(({ id }) => id));
  for (const id of [...taskIds, ...milestoneIds]) {
    if (!known.has(id)) problems.push({ path: '', message: `${id} does not exist in this project` });
  }
  if (problems.length > 0) throw invalid(problems);
}

/** The existing tasks and milestones that these changes refer to. */
export function mentionedIn(changes: readonly Change[]): { taskIds: string[]; milestoneIds: string[] } {
  const idIn = (link: ChangeLink | null): string[] => (link && 'id' in link ? [link.id] : []);
  const taskIds = changes.flatMap((change) =>
    change.type === 'update_task'
      ? [change.taskId]
      : change.type === 'create_task'
        ? [...idIn(change.parent), ...change.after.flatMap(idIn)]
        : [],
  );
  const milestoneIds = changes.flatMap((change) =>
    change.type === 'create_task' ? idIn(change.milestone) : [],
  );
  return { taskIds: [...new Set(taskIds)], milestoneIds: [...new Set(milestoneIds)] };
}

async function readByKey(
  tx: TenantTx,
  orgId: string,
  project: { id: string; key: string },
  keys: readonly (string | null)[],
): Promise<Map<string, { id: string; version: number }>> {
  const numbers = keys.flatMap((key) => {
    const [, projectKey, number] = taskKeyPattern.exec(key?.toUpperCase() ?? '') ?? [];
    return projectKey === project.key ? [Number(number)] : [];
  });
  const rows = await tx
    .selectFrom('tasks')
    .select(['id', 'number', 'version'])
    .where('org_id', '=', orgId)
    .where('project_id', '=', project.id)
    .where('number', '=', sql<number>`any(${numbers}::int[])`)
    .where('deleted_at', 'is', null)
    .execute();
  return new Map(rows.map(({ id, number, version }) => [`${project.key}-${number}`, { id, version }]));
}
