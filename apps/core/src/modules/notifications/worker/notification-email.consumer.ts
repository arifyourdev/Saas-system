import type { Notification } from '@saas/contracts';
import { sql } from 'kysely';
import { z } from 'zod';

import { CoreDb, type TenantTx } from '../../../platform/database/core-db.js';
import { Mailer } from '../../../platform/email/mailer.js';
import { plainName } from '../../../platform/email/plain-name.js';
import type { DomainEvent, ExternalConsumer } from '../../../platform/events/event.js';
import { readOrgAccess } from '../../access/index.js';
import {
  ownNotifications,
  selectNotifications,
  toNotification,
} from '../application/notification-queries.js';
import { notificationCreated } from './notify.consumer.js';

const payloadSchema = z.object({ recipientUserId: z.uuid(), email: z.boolean() });
const maxListed = 20;

interface Digest {
  to: string;
  organization: string;
  items: Notification[];
}

/**
 * Emails what someone has not read after a few minutes. One email holds everything that is waiting for them, so
 * a busy discussion does not fill their inbox, and what they read in the product meanwhile is left out.
 */
export class NotificationEmail implements ExternalConsumer {
  readonly name = 'notification-email';
  readonly eventTypes = [notificationCreated];

  constructor(
    private readonly db: CoreDb,
    private readonly mailer: Mailer,
    private readonly webUrl: string,
    readonly delaySeconds: number,
  ) {}

  async deliver(event: DomainEvent): Promise<void> {
    const { orgId } = event;
    const { recipientUserId, email } = payloadSchema.parse(event.payload);
    if (!orgId || !email) return;
    const digest = await this.db.tenant({ orgId, userId: null }, (tx) =>
      collect(tx, orgId, recipientUserId, event.id),
    );
    if (!digest) return;
    await this.mailer.send({ id: event.id, ...write(digest, orgId, this.webUrl) });
  }
}

/**
 * Marks everything unread as belonging to this event's email, then reads what belongs to it. Another attempt
 * finds the same ones again, and another event finds none of them.
 */
async function collect(tx: TenantTx, orgId: string, userId: string, eventId: string): Promise<Digest | null> {
  const access = await readOrgAccess(tx, orgId, userId);
  if (!access) return null;
  await sql`
    with due as (
      select id from core.notifications
      where org_id = ${orgId} and recipient_user_id = ${userId} and read_at is null
        and email and email_event_id is null
      order by id for update
    )
    update core.notifications n set email_event_id = ${eventId} from due
    where n.org_id = ${orgId} and n.id = due.id`.execute(tx);
  const picked = ownNotifications(tx, access)
    .where('n.email_event_id', '=', eventId)
    .where('n.read_at', 'is', null)
    .orderBy('n.id')
    .limit(maxListed + 1);
  const rows = await selectNotifications(tx, orgId, picked).orderBy('n.id').execute();
  if (rows.length === 0) return null;
  const { email, name } = await tx
    .selectFrom('identity.users as u')
    .innerJoin('organizations as o', (join) => join.on('o.id', '=', orgId))
    .select(['u.email', 'o.name'])
    .where('u.id', '=', userId)
    .executeTakeFirstOrThrow();
  return email === null ? null : { to: email, organization: name, items: rows.map(toNotification) };
}

function write({ to, organization, items }: Digest, orgId: string, webUrl: string) {
  const lines = items.slice(0, maxListed).map((item) => `${sentence(item)}\n${link(item, orgId, webUrl)}`);
  const [first] = items;
  const subject =
    items.length === 1 && first ? sentence(first) : `New notifications in ${plainName(organization)}`;
  const more = items.length > maxListed ? '\n\nThere are more in the product.' : '';
  return {
    to,
    // Mail programs cut long subjects anyway, and a title can have 300 characters.
    subject: subject.length > 150 ? `${subject.slice(0, 149)}…` : subject,
    text: `${lines.join('\n\n')}${more}

--
You get this email because you are a member of "${plainName(organization)}".
Choose what to be notified about: ${webUrl}/orgs/${orgId}/settings/notifications
`,
  };
}

/** Quotes titles but never what someone wrote in a comment: email is easily forwarded and kept for years. */
function sentence(item: Notification): string {
  const { type, actor, task, project, status, dueDate, plan, endsAt, metric } = item;
  const who = actor ? plainName(actor.displayName) : 'Someone';
  const what = task ? `${task.key} ${plainName(task.title)}` : plainName(project?.name ?? '');
  switch (type) {
    case 'task.assigned':
      return `${who} assigned you ${what}`;
    case 'task.due_soon':
      return `${what} is due on ${dueDate ? day.format(new Date(dueDate)) : 'the next day'}`;
    case 'task.status_changed':
      return `${who} moved ${what} to ${plainName(status ?? '')}`;
    case 'comment.mentioned':
      return `${who} mentioned you in ${what}`;
    case 'comment.created':
      return `${who} commented on ${what}`;
    case 'project.added':
      return `${who} added you to the project ${what}`;
    case 'file.rejected':
      return `A file you added to ${what} was refused, because it may contain a virus`;
    case 'billing.payment_failed':
      return `A payment for the ${plan} plan failed. Check the payment method to keep the plan`;
    case 'billing.trial_ending':
      return `The free trial of the ${plan} plan ends on ${endsAt ? day.format(new Date(endsAt)) : 'its last day'}, and payment begins`;
    case 'billing.plan_ended':
      return `The ${plan} plan has ended. The limits of the Free plan apply now, and nothing was deleted`;
    case 'usage.warned':
      return `More than 80% of the ${metric === 'storage_bytes' ? 'storage' : 'AI credits of this month'} is used`;
    case 'ai.proposal_waiting':
      return `The assistant suggested changes in ${what}, which wait for your decision`;
  }
}

const day = new Intl.DateTimeFormat('en-GB', { dateStyle: 'long', timeZone: 'UTC' });

function link({ type, task, project, conversationId }: Notification, orgId: string, webUrl: string): string {
  const base = `${webUrl}/orgs/${orgId}`;
  if (type.startsWith('billing.') || type === 'usage.warned') return `${base}/settings/billing`;
  if (conversationId) return `${base}/assistant/${conversationId}`;
  if (task) return `${base}/tasks/${task.id}`;
  return project ? `${base}/projects/${project.id}` : base;
}
