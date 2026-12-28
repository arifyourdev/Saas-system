import type { AuditEntry } from '@saas/contracts';

import { toWords } from '@/lib/format';

/** What happened, to be read after the name of who did it. New ones fall back to the name the API uses. */
const actions: Record<string, string> = {
  'organization.created': 'created the organization',
  'organization.updated': 'changed the settings of the organization',
  'organization.closed': 'closed the organization',
  'member.joined': 'joined the organization',
  'member.left': 'left the organization',
  'member.removed': 'removed a member',
  'member.suspended': 'suspended a member',
  'member.restored': 'let a suspended member back in',
  'member.role_changed': 'changed the role of a member',
  'invitation.sent': 'invited someone',
  'invitation.created': 'invited someone',
  'invitation.resent': 'sent an invitation again',
  'invitation.revoked': 'withdrew an invitation',
  'role.created': 'created a role',
  'role.updated': 'changed a role',
  'role.deleted': 'deleted a role',
  'team.created': 'created a team',
  'team.updated': 'changed a team',
  'team.deleted': 'deleted a team',
  'team.member_added': 'added someone to a team',
  'team.member_changed': 'changed who leads a team',
  'team.member_removed': 'removed someone from a team',
  'project.created': 'created a project',
  'project.updated': 'changed a project',
  'project.deleted': 'deleted a project',
  'project.member_set': 'gave someone a role in a project',
  'project.member_removed': 'removed someone from a project',
  'project.team_set': 'gave a team a role in a project',
  'project.team_removed': 'removed a team from a project',
  'attachment.infected': 'refused a file, because it may contain a virus',
  'ai_proposal.accepted': 'accepted suggestions of the assistant',
  'subscription.checkout_started': 'opened the page to buy a plan',
  'subscription.plan_chosen': 'chose another plan',
  'subscription.changed': 'updated the plan',
  'subscription.cancelled': 'cancelled the plan',
  'subscription.resumed': 'took back the cancellation of the plan',
};

export const describeAction = (action: string): string => actions[action] ?? toWords(action).toLowerCase();

export interface Detail {
  name: string;
  /** One value, or the one before and the one after. */
  values: string[];
  /** What the values are IDs of. */
  kind: 'text' | 'role' | 'person' | 'team' | 'project';
}

const kinds: Record<string, Detail['kind']> = {
  role: 'role',
  roleId: 'role',
  from: 'role',
  to: 'role',
  userId: 'person',
  invitedBy: 'person',
  teamId: 'team',
  projectId: 'project',
};
const words: Record<string, string> = { org: 'open to the organization', private: 'members only' };
const uuid = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

/** Leaves out what would tell a reader nothing, such as an ID of something without a name. */
export function describeDetails({ action, targetType, targetId, metadata }: AuditEntry): Detail[] {
  const fields = Object.entries(metadata).filter(([name, value]) => !(name === 'isLead' && value === false));
  // From and to are one change.
  const [from, to] = [metadata['from'], metadata['to']];
  const isMove = action === 'member.role_changed' && typeof from === 'string' && typeof to === 'string';
  const list: Detail[] = isMove
    ? [{ name: 'Role', values: [from, to], kind: 'role' }]
    : fields.flatMap(([name, value]) => {
        const kind = kinds[name] ?? 'text';
        const isPair = Array.isArray(value) && value.length === 2 && name !== 'permissions';
        const values = (isPair ? value : [value])
          .map(toText)
          .map((one) => (name === 'visibility' ? (words[one] ?? one) : one));
        if (kind === 'text' && values.every((one) => uuid.test(one))) return [];
        return [{ name: nameOf(name), values, kind }];
      });
  const target = targetId === null || 'name' in metadata ? null : targetOf(targetType, action);
  return target && targetId ? [{ ...target, values: [targetId] }, ...list] : list;
}

function targetOf(type: string, action: string): Omit<Detail, 'values'> | null {
  // The sentence already says who it is about.
  if (action === 'member.joined' || action === 'member.left') return null;
  if (type === 'member') return { name: 'Member', kind: 'person' };
  if (type === 'team') return { name: 'Team', kind: 'team' };
  return type === 'project' ? { name: 'Project', kind: 'project' } : null;
}

/** `preferences.weekStartsOn` to "Week starts on". */
const nameOf = (field: string): string => {
  const last = field.split('.').at(-1) ?? field;
  const words = last.replace(/Id$/, '').replaceAll(/([a-z])([A-Z])/g, '$1 $2');
  return fieldNames[last] ?? toWords(words.toLowerCase());
};
const fieldNames: Record<string, string> = {
  userId: 'Person',
  isLead: 'Lead',
  requireMfa: 'Two-step sign-in required',
  individualAnalyticsEnabled: 'Figures about single people',
  enabled: 'Assistant',
  memberCreditsPerMonth: 'AI credits for each person',
};

type Value = AuditEntry['metadata'][string];
function toText(value: Value | undefined): string {
  if (value === null || value === undefined || value === '') return 'none';
  if (value === true || value === 'true') return 'yes';
  if (value === false || value === 'false') return 'no';
  if (Array.isArray(value)) return value.length === 0 ? 'none' : value.map(toText).join(', ');
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}
