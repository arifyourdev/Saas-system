'use client';

import type { Organization, Permission } from '@saas/contracts';
import { useQuery } from '@tanstack/react-query';
import { createContext, use, useEffect, useMemo, type ReactNode } from 'react';

import { ok } from '@/api/client';
import { keys } from '@/api/keys';
import { useApi, useServices } from '@/services';
import { useProfile } from './organizations';

export interface Me {
  userId: string;
  displayName: string;
}

interface OrgState {
  orgId: string;
  org: Organization;
  me: Me;
  role: string;
  /** For showing or hiding buttons. The API decides again, so a mistake here lets nobody do anything. */
  can: (permission: Permission) => boolean;
  keys: ReturnType<typeof keys.org>;
}

const OrgContext = createContext<OrgState | null>(null);

export function useOrg(): OrgState {
  const org = use(OrgContext);
  if (!org) throw new Error('Used outside of an organization');
  return org;
}

/** What every page of an organization needs to know first. */
export function useOrgState(orgId: string) {
  const api = useApi();
  const orgKeys = useMemo(() => keys.org(orgId), [orgId]);
  const path = { orgId };
  const organization = useQuery({
    queryKey: orgKeys.organization,
    queryFn: () => ok(api.GET('/v1/orgs/{orgId}', { params: { path } })),
  });
  const access = useQuery({
    queryKey: orgKeys.access,
    queryFn: () => ok(api.GET('/v1/orgs/{orgId}/me', { params: { path } })),
  });
  const profile = useProfile();
  const org = organization.data;
  const mine = access.data;
  const me = profile.data;
  const state = useMemo<OrgState | null>(() => {
    if (!org || !mine || !me) return null;
    const permissions = new Set<Permission>(mine.permissions);
    return {
      orgId,
      org,
      me: { userId: me.id, displayName: me.displayName },
      role: mine.role.name,
      can: (permission) => permissions.has(permission),
      keys: orgKeys,
    };
  }, [orgId, orgKeys, org, mine, me]);
  // Someone who lost access has an old copy of everything. The refusal counts, not the copy.
  const refused = [organization.error, access.error].find((error) => error !== null) ?? null;
  return { state, error: refused ?? profile.error, queries: [organization, access, profile] };
}

export function OrgProvider({ state, children }: { state: OrgState; children: ReactNode }) {
  return <OrgContext value={state}>{children}</OrgContext>;
}

/** Hears about changes in this place for as long as the component is on the screen. */
export function useLivePlace(orgId: string, projectId: string | null, enabled = true): void {
  const { live } = useServices();
  useEffect(
    () => (enabled ? live.enter({ orgId, projectId }) : undefined),
    [live, orgId, projectId, enabled],
  );
}
