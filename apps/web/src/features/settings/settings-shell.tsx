'use client';

import type { ReactNode } from 'react';

import { LinkTabs } from '@/ui/tabs';
import { useOrg } from '../org/org-context';

/** The parts of the settings that this person can use. Each page still handles being refused. */
export function SettingsShell({ children }: { children: ReactNode }) {
  const { orgId, can } = useOrg();
  const tabs = [
    { path: 'general', label: 'General', shown: true },
    { path: 'notifications', label: 'Your notifications', shown: true },
    { path: 'security', label: 'Security', shown: can('security.manage') },
    { path: 'roles', label: 'Roles', shown: can('role.manage') || can('member.update') },
    { path: 'labels', label: 'Labels', shown: true },
    { path: 'assistant', label: 'Assistant', shown: can('ai.manage') },
    { path: 'billing', label: 'Plan and billing', shown: can('billing.read') },
    { path: 'audit', label: 'Audit log', shown: can('audit.read') },
  ];
  return (
    <>
      <div className="grid gap-2 border-b border-line bg-panel px-4 pt-5 sm:px-6">
        <h1 className="text-xl font-semibold tracking-tight">Settings</h1>
        <LinkTabs
          label="Settings"
          tabs={tabs
            .filter(({ shown }) => shown)
            .map(({ path, label }) => ({ href: `/orgs/${orgId}/settings/${path}`, label }))}
        />
      </div>
      <div className="grid max-w-5xl gap-10 px-4 py-6 sm:px-6">{children}</div>
    </>
  );
}
