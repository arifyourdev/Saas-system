'use client';

import { clsx } from 'clsx';
import { Plus } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';

import { ButtonLink } from '@/ui/button';
import { Loaded, More, Skeleton } from '@/ui/loaded';
import { Notice } from '@/ui/notice';
import { Page } from '@/ui/page';
import { Ago } from '@/ui/time';
import { useOrg } from '../org/org-context';
import { useAssistant, useConversations } from './queries';

/** Conversations beside the one that is open. On a narrow screen they are below the start page instead. */
export function AssistantShell({ children }: { children: ReactNode }) {
  const { orgId, can } = useOrg();
  const assistant = useAssistant();
  const path = usePathname();
  const base = `/orgs/${orgId}/assistant`;
  if (!can('ai.use')) {
    return (
      <Page title="Assistant">
        <Notice>Your role does not include the assistant. An administrator can change that.</Notice>
      </Page>
    );
  }
  return (
    <Loaded
      query={assistant}
      skeleton={
        <div className="grid gap-6 p-6">
          <Skeleton className="h-8" />
          <Skeleton rows={5} />
        </div>
      }
    >
      {({ available, enabled }) =>
        available && enabled ? (
          <div className="lg:grid lg:grid-cols-[minmax(0,1fr)_16rem]">
            <div className="min-w-0">{children}</div>
            <aside
              aria-label="Your conversations"
              className={clsx(
                'px-4 pb-6 sm:px-6 lg:sticky lg:top-13 lg:block lg:h-[calc(100dvh-3.25rem)] lg:overflow-y-auto lg:border-l lg:border-line lg:p-3',
                path !== base && 'hidden',
              )}
            >
              <Conversations base={base} />
            </aside>
          </div>
        ) : (
          <Page title="Assistant">
            <Unavailable available={available} />
          </Page>
        )
      }
    </Loaded>
  );
}

function Unavailable({ available }: { available: boolean }) {
  const { orgId, can } = useOrg();
  if (!available) {
    return <Notice>This installation has no assistant. Whoever runs it can add one.</Notice>;
  }
  return (
    <Notice
      action={
        can('ai.manage') ? (
          <ButtonLink size="sm" href={`/orgs/${orgId}/settings/assistant`}>
            Open settings
          </ButtonLink>
        ) : null
      }
    >
      The assistant is turned off in this organization.
    </Notice>
  );
}

function Conversations({ base }: { base: string }) {
  const list = useConversations();
  const path = usePathname();
  return (
    <div className="grid gap-2">
      <div className="flex items-center justify-between gap-2 lg:pl-2">
        <h2 className="font-semibold">Conversations</h2>
        <ButtonLink size="sm" look="quiet" href={base} aria-current={path === base ? 'page' : undefined}>
          <Plus aria-hidden />
          New
        </ButtonLink>
      </div>
      <Loaded query={list}>
        {(conversations) =>
          conversations.length === 0 ? (
            <p className="text-ink-soft lg:px-2">Only you can see what you ask here.</p>
          ) : (
            <ul className="grid gap-0.5">
              {conversations.map(({ id, title, updatedAt }) => {
                const current = path === `${base}/${id}`;
                return (
                  <li key={id}>
                    <Link
                      href={`${base}/${id}`}
                      aria-current={current ? 'page' : undefined}
                      className={clsx(
                        'grid rounded-md px-2 py-1.5',
                        current ? 'bg-brand-wash text-brand-ink' : 'hover:bg-hover',
                      )}
                    >
                      <span className="truncate font-medium">{title}</span>
                      <span className={clsx('text-xs', !current && 'text-ink-soft')}>
                        <Ago at={updatedAt} />
                      </span>
                    </Link>
                  </li>
                );
              })}
            </ul>
          )
        }
      </Loaded>
      <More query={list} />
    </div>
  );
}
