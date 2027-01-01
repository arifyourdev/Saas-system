import type { Hint, HintType } from '@saas/contracts';
import type { QueryKey } from '@tanstack/react-query';

import { keys } from '@/api/keys';

type Org = ReturnType<typeof keys.org>;

/** What has to be read again after a hint. Only what is on the screen is read at once; the rest when it is next needed. */
const stale: Record<HintType, (org: Org, hint: Hint) => QueryKey[]> = {
  'task.created': (org, hint) => [...inProject(org, hint), org.tasks, ...inTask(org, hint)],
  'task.deleted': (org, hint) => [...inProject(org, hint), org.tasks, ...inTask(org, hint)],
  'task.updated': (org, hint) => [
    ...(hint.projectId ? [org.project(hint.projectId).board, ...overview(org, hint)] : []),
    org.tasks,
    ...inTask(org, hint),
    // Finishing a task changes the tasks that wait for it, and how far its milestone is.
    ...(hint.changed.includes('status') ? [org.anyTask, ...progress(org, hint)] : []),
    ...(hint.changed.includes('milestoneId') ? progress(org, hint) : []),
  ],
  'comment.created': comments,
  'comment.updated': comments,
  'comment.deleted': comments,
  'file.uploaded': files,
  'file.ready': files,
  'file.rejected': files,
  'file.deleted': files,
  'milestone.created': milestones,
  'milestone.updated': milestones,
  'milestone.deleted': (org, hint) => [...milestones(org, hint), org.tasks, org.anyTask],
  'workflow.changed': (org, hint) => [
    ...(hint.projectId ? [org.project(hint.projectId).statuses, org.project(hint.projectId).board] : []),
    ...overview(org, hint),
    org.tasks,
  ],
  'project.updated': (org, hint) => [...detail(org, hint), org.projects],
  'project.deleted': (org, hint) => [...detail(org, hint), org.projects, org.tasks],
  'organization.updated': (org) => [org.organization, org.assistant, keys.organizations],
  'access.changed': (org) => [
    ...[org.access, org.members, org.invitations, org.roles, org.teams, org.projects, org.anyProject],
    keys.organizations,
  ],
  'labels.changed': (org) => [org.labels],
  'projects.changed': (org) => [org.projects],
  'billing.changed': (org) => [org.billing, org.usage, org.assistant],
  'notification.created': (org) => [org.notifications],
  'notification.read': (org) => [org.notifications],
  'ai.run_changed': (org) => [org.conversations, org.assistant, org.usage],
};

export function staleAfter(hint: Hint): QueryKey[] {
  // A newer server can send types that this page does not know yet.
  const find = (stale as Partial<typeof stale>)[hint.type];
  return find ? find(keys.org(hint.orgId), hint) : [];
}

function inProject(org: Org, hint: Hint): QueryKey[] {
  if (!hint.projectId) return [];
  return [org.project(hint.projectId).board, ...progress(org, hint), ...overview(org, hint)];
}
function progress(org: Org, { projectId }: Hint): QueryKey[] {
  return projectId ? [org.project(projectId).progress] : [];
}
/** The counts and the latest changes on the page Summary. */
function overview(org: Org, { projectId }: Pick<Hint, 'projectId'>): QueryKey[] {
  return projectId ? [org.project(projectId).summary, org.project(projectId).activity] : [];
}
function inTask(org: Org, { taskId }: Hint): QueryKey[] {
  return taskId ? [org.task(taskId).detail, org.task(taskId).activity] : [];
}
function comments(org: Org, { taskId }: Hint): QueryKey[] {
  return taskId ? [org.task(taskId).comments] : [];
}
function files(org: Org, { taskId }: Hint): QueryKey[] {
  return taskId ? [org.task(taskId).files, org.task(taskId).activity, org.usage] : [];
}
function milestones(org: Org, { projectId }: Hint): QueryKey[] {
  return projectId ? [org.project(projectId).milestones] : [];
}
function detail(org: Org, { projectId }: Hint): QueryKey[] {
  return projectId ? [org.project(projectId).detail] : [];
}
