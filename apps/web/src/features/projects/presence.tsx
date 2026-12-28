'use client';

import { useEffect } from 'react';
import { useStore } from 'zustand';

import { useServices } from '@/services';
import { Avatar } from '@/ui/avatar';
import { useLivePlace, useOrg } from '../org/org-context';
import { useMemberName } from '../people/people';

/** Says that this person is here, with this task open, and stops when they turn to another tab. */
export function useLook(projectId: string, taskId: string | null): void {
  const { live } = useServices();
  const { orgId } = useOrg();
  useLivePlace(orgId, projectId);
  useEffect(() => {
    const look = () => {
      live.look(document.visibilityState === 'visible' ? { orgId, projectId, taskId } : null);
    };
    look();
    document.addEventListener('visibilitychange', look);
    return () => {
      document.removeEventListener('visibilitychange', look);
    };
  }, [live, orgId, projectId, taskId]);
  useEffect(
    () => () => {
      live.look(null);
    },
    [live, projectId],
  );
}

const shown = 4;

export function PresenceList({ projectId }: { projectId: string }) {
  const { me } = useOrg();
  const { liveStatus } = useServices();
  const presence = useStore(liveStatus, (state) => state.presence[projectId]);
  const others = [...new Set(presence?.people.map(({ userId }) => userId))].filter(
    (userId) => userId !== me.userId,
  );
  if (others.length === 0) return null;
  return (
    <ul aria-label="Also here now" className="flex items-center -space-x-1 max-sm:hidden">
      {others.slice(0, shown).map((userId) => (
        <li key={userId} className="rounded-full ring-2 ring-panel">
          <Here userId={userId} />
        </li>
      ))}
      {others.length > shown ? (
        <li className="pl-3 text-[0.8125rem] text-ink-soft">and {others.length - shown} more</li>
      ) : null}
    </ul>
  );
}

function Here({ userId }: { userId: string }) {
  const name = useMemberName(userId);
  return <Avatar person={{ userId, displayName: name ?? '…' }} size="md" alone />;
}
