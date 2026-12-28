import type { Place } from '@saas/contracts';

/** Names of Socket.IO rooms. Each begins with the organization, so no two tenants can ever share one. */
export const roomOf = ({ orgId, projectId }: Place): string =>
  projectId === null ? `org/${orgId}` : `org/${orgId}/project/${projectId}`;

/** For notifications, which only one person may hear about. Joined and left together with the organization. */
export const personalRoom = (orgId: string, userId: string): string => `org/${orgId}/user/${userId}`;

export const sessionRoom = (sessionId: string): string => `session/${sessionId}`;

/** Which place a room stands for, or null for rooms of another kind. */
export function placeOf(room: string): Place | null {
  const [kind, orgId, inside, projectId = null] = room.split('/');
  if (kind !== 'org' || !orgId || (inside !== undefined && inside !== 'project')) return null;
  return { orgId, projectId };
}
