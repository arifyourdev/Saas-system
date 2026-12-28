import type { Notification } from '@saas/contracts';

import { formatDay, formatMomentDay } from '@/lib/format';

/** One sentence. The names in it are written by other people, and React shows them as plain text. */
export function describeNotification(item: Notification): string {
  const { type, actor, task, project, status, dueDate, plan, endsAt, metric } = item;
  const who = actor?.displayName ?? 'Someone';
  const what = task ? `${task.key} ${task.title}` : (project?.name ?? '');
  switch (type) {
    case 'task.assigned':
      return `${who} assigned you ${what}`;
    case 'task.due_soon':
      return `${what} is due on ${dueDate ? formatDay(dueDate) : 'the next day'}`;
    case 'task.status_changed':
      return `${who} moved ${what} to ${status ?? 'another status'}`;
    case 'comment.mentioned':
      return `${who} mentioned you in ${what}`;
    case 'comment.created':
      return `${who} commented on ${what}`;
    case 'project.added':
      return `${who} added you to the project ${what}`;
    case 'file.rejected':
      return `A file you added to ${what} was refused, because it may contain a virus`;
    case 'billing.payment_failed':
      return `A payment for the ${plan ?? 'paid'} plan failed. Check the payment method to keep the plan`;
    case 'billing.trial_ending':
      return `The free trial of the ${plan ?? 'paid'} plan ends on ${endsAt ? formatMomentDay(endsAt) : 'its last day'}, and payment begins`;
    case 'billing.plan_ended':
      return `The ${plan ?? 'paid'} plan has ended. The limits of the Free plan apply now, and nothing was deleted`;
    case 'usage.warned':
      return `More than 80% of the ${metric === 'storage_bytes' ? 'storage' : 'AI credits of this month'} is used`;
    case 'ai.proposal_waiting':
      return `The assistant suggested changes${what ? ` in ${what}` : ''}, and they wait for your decision`;
    default:
      // From a newer server.
      return 'Something happened that this page does not know yet. Reload it to see more.';
  }
}

export function notificationPath(item: Notification, orgId: string): string {
  const { type, task, project, conversationId } = item;
  const base = `/orgs/${orgId}`;
  if (type === 'ai.proposal_waiting') {
    return conversationId ? `${base}/assistant/${conversationId}` : `${base}/assistant`;
  }
  if (type.startsWith('billing.') || type === 'usage.warned') return `${base}/settings/billing`;
  if (task) return `${base}/tasks/${task.id}`;
  return project ? `${base}/projects/${project.id}` : base;
}
