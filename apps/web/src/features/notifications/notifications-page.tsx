'use client';

import type { Notification } from '@saas/contracts';
import { clsx } from 'clsx';
import { Bell, CheckCheck, MailOpen, Mail } from 'lucide-react';
import Link from 'next/link';
import { useState } from 'react';

import { ok } from '@/api/client';
import { useAction } from '@/api/use-action';
import { useList } from '@/api/use-list';
import { Avatar } from '@/ui/avatar';
import { Button, ButtonLink, IconButton } from '@/ui/button';
import { Empty, Loaded, More } from '@/ui/loaded';
import { Page } from '@/ui/page';
import { Picker } from '@/ui/picker';
import { Ago } from '@/ui/time';
import { useOrg } from '../org/org-context';
import { describeNotification, notificationPath } from './notification-text';

export function NotificationsPage() {
  const { orgId, keys } = useOrg();
  const [unread, setUnread] = useState(false);
  const notifications = useList<Notification>([...keys.notifications, { unread }], (api, cursor) =>
    ok(
      api.GET('/v1/orgs/{orgId}/notifications', {
        params: { path: { orgId }, query: { cursor, limit: 30, unread: unread ? 'true' : undefined } },
      }),
    ),
  );
  const newest = notifications.data?.[0];
  const readAll = useAction({
    run: (api, upTo: string) =>
      ok(
        api.POST('/v1/orgs/{orgId}/notifications/read-all', { params: { path: { orgId } }, body: { upTo } }),
      ),
    stale: [keys.notifications],
  });
  return (
    <Page
      title="Notifications"
      width="text"
      actions={
        <>
          <Picker
            label="Which notifications"
            look="filter"
            value={unread ? 'unread' : 'all'}
            options={[
              { value: 'all', label: 'All' },
              { value: 'unread', label: 'Unread' },
            ]}
            onChange={(value) => {
              setUnread(value === 'unread');
            }}
          />
          <Button
            size="sm"
            disabled={!notifications.data?.some(({ readAt }) => readAt === null)}
            pending={readAll.isPending}
            onClick={() => {
              if (newest) readAll.mutate(newest.id);
            }}
          >
            <CheckCheck aria-hidden />
            Mark all as read
          </Button>
          <ButtonLink size="sm" look="quiet" href={`/orgs/${orgId}/settings/notifications`}>
            Choose what you get
          </ButtonLink>
        </>
      }
    >
      <Loaded query={notifications}>
        {(list) =>
          list.length === 0 ? (
            <Empty title={unread ? 'You have read everything' : 'Nothing yet'}>
              You hear about tasks you are given, comments that name you, and changes to what you watch.
            </Empty>
          ) : (
            <ul
              aria-label="Notifications"
              className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-panel"
            >
              {list.map((item) => (
                <NotificationEntry key={item.id} item={item} />
              ))}
            </ul>
          )
        }
      </Loaded>
      <More query={notifications} />
    </Page>
  );
}

export function NotificationEntry({ item }: { item: Notification }) {
  const { orgId, keys } = useOrg();
  const isNew = item.readAt === null;
  const params = { path: { orgId, notificationId: item.id } };
  const mark = useAction({
    run: (api, read: boolean) =>
      read
        ? ok(api.PUT('/v1/orgs/{orgId}/notifications/{notificationId}/read', { params }))
        : ok(api.DELETE('/v1/orgs/{orgId}/notifications/{notificationId}/read', { params })),
    stale: [keys.notifications],
  });
  return (
    <li
      className={clsx(
        'relative flex items-start gap-3 px-3 py-3 hover:bg-hover sm:px-4',
        isNew && 'bg-brand-wash/60',
      )}
    >
      <span className="pt-0.5">
        {item.actor ? (
          <Avatar person={item.actor} size="md" />
        ) : (
          <span className="flex size-8 items-center justify-center rounded-full bg-hover text-ink-soft">
            <Bell aria-hidden className="size-4" />
          </span>
        )}
      </span>
      <div className="grid min-w-0 flex-1 gap-0.5">
        <Link
          href={notificationPath(item, orgId)}
          className={clsx(
            'text-pretty wrap-anywhere outline-none after:absolute after:inset-0 focus-visible:after:outline-2 focus-visible:after:-outline-offset-2 focus-visible:after:outline-brand-ink',
            isNew && 'font-medium',
          )}
          onClick={() => {
            if (isNew) mark.mutate(true);
          }}
        >
          {isNew ? <span className="sr-only">Unread: </span> : null}
          {describeNotification(item)}
        </Link>
        <span className="text-[0.8125rem] text-ink-soft">
          {item.project && item.task ? `${item.project.name} · ` : null}
          <Ago at={item.at} />
        </span>
      </div>
      <span className="relative z-10">
        <IconButton
          label={isNew ? 'Mark as read' : 'Mark as unread'}
          onClick={() => {
            mark.mutate(isNew);
          }}
        >
          {isNew ? <MailOpen /> : <Mail />}
        </IconButton>
      </span>
    </li>
  );
}
