'use client';

import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

import { lastOrganization } from '@/lib/last-organization';
import { Loaded } from '@/ui/loaded';
import { Title } from '@/ui/title';
import { useOrganizations } from './organizations';

/** The first page after signing in: the organization of last time, or the only one, or a choice. */
export function Start() {
  const router = useRouter();
  const organizations = useOrganizations();
  const { data } = organizations;
  useEffect(() => {
    if (!data) return;
    const last =
      data.find(({ id }) => id === lastOrganization()) ?? (data.length === 1 ? data[0] : undefined);
    router.replace(last ? `/orgs/${last.id}` : '/orgs');
  }, [data, router]);
  return (
    <main className="mx-auto max-w-md p-6">
      <Title />
      <Loaded query={organizations}>{() => null}</Loaded>
    </main>
  );
}
