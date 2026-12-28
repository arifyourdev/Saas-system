'use client';

import { memberStatuses, type Member, type MemberStatus } from '@saas/contracts';
import { MoreHorizontal, UserMinus, UserPlus, UserRoundCheck, UserRoundX } from 'lucide-react';
import { useState } from 'react';

import { ifVersion, ok } from '@/api/client';
import { useAction } from '@/api/use-action';
import { useList } from '@/api/use-list';
import { formatMomentDay } from '@/lib/format';
import { useDebounced } from '@/lib/use-debounced';
import { Avatar } from '@/ui/avatar';
import { Button, IconButton } from '@/ui/button';
import { Confirm, useOpen } from '@/ui/dialog';
import { Empty, Loaded, More } from '@/ui/loaded';
import { Menu, MenuItem } from '@/ui/menu';
import { Page, Table } from '@/ui/page';
import { Picker } from '@/ui/picker';
import { SearchInput } from '@/ui/search-input';
import { useOrg } from '../org/org-context';
import { useRoles } from '../roles/queries';
import { Invitations, InviteDialog } from './invitations';

const statusNames: Record<MemberStatus, string> = {
  active: 'Active',
  suspended: 'Suspended',
  removed: 'Left',
};

export function MembersPage() {
  const { orgId, can, keys } = useOrg();
  const inviting = useOpen();
  const roles = useRoles();
  const [text, setText] = useState('');
  const [status, setStatus] = useState<MemberStatus>('active');
  const query = { q: useDebounced(text.trim()) || undefined, status, limit: 50 };
  const members = useList<Member>(
    [...keys.members, query],
    (api, cursor) =>
      ok(api.GET('/v1/orgs/{orgId}/members', { params: { path: { orgId }, query: { ...query, cursor } } })),
    { keepPrevious: true },
  );
  const orgRoles = (roles.data ?? []).filter(({ scope }) => scope === 'org');
  return (
    <Page
      title="Members"
      actions={
        can('member.invite') ? (
          <Button look="primary" onClick={inviting.show}>
            <UserPlus aria-hidden />
            Invite
          </Button>
        ) : null
      }
    >
      <div className="grid gap-4">
        <div className="flex flex-wrap items-center gap-2">
          <SearchInput label="Search names and addresses" value={text} onChange={setText} />
          <Picker
            label="Which members"
            look="filter"
            value={status}
            options={memberStatuses.map((value) => ({ value, label: statusNames[value] }))}
            onChange={(value) => {
              setStatus(memberStatuses.find((one) => one === value) ?? 'active');
            }}
          />
        </div>
        <Loaded query={members}>
          {(list) =>
            list.length === 0 ? (
              <Empty title="Nobody matches">Try another name or another list.</Empty>
            ) : (
              <Table label="Members" head={['Name', 'Role', 'Since', '']}>
                {list.map((member) => (
                  <MemberRow key={member.userId} member={member} roles={orgRoles} />
                ))}
              </Table>
            )
          }
        </Loaded>
        <More query={members} />
      </div>
      {can('member.invite') ? <Invitations /> : null}
      <InviteDialog {...inviting} roles={orgRoles} />
    </Page>
  );
}

interface MemberRowProps {
  member: Member;
  roles: { id: string; name: string; description: string }[];
}

function MemberRow({ member, roles }: MemberRowProps) {
  const { orgId, org, me, can, keys } = useOrg();
  const removing = useOpen();
  const { userId, displayName, email, role, status, joinedAt, version } = member;
  const path = { orgId, userId };
  const itsMe = userId === me.userId;
  const stale = [keys.members, keys.teams, keys.usage];
  const setRole = useAction({
    run: (api, roleId: string) =>
      ok(
        api.PUT('/v1/orgs/{orgId}/members/{userId}/role', {
          params: { path, header: ifVersion(version) },
          body: { roleId },
        }),
      ),
    stale: [keys.members, keys.access],
    done: `The role of ${displayName} is changed`,
  });
  const setStatus = useAction({
    run: (api, next: 'active' | 'suspended') =>
      ok(
        api.PATCH('/v1/orgs/{orgId}/members/{userId}', {
          params: { path, header: ifVersion(version) },
          body: { status: next },
        }),
      ),
    stale,
    done: ({ status: now }) =>
      now === 'active' ? `${displayName} is active again` : `${displayName} is suspended`,
  });
  const remove = useAction({
    run: (api) => ok(api.DELETE('/v1/orgs/{orgId}/members/{userId}', { params: { path } })),
    stale: [...stale, keys.tasks],
    done: `${displayName} is removed`,
    onDone: removing.close,
  });
  const mayUpdate = can('member.update') && !itsMe;
  const mayRemove = can('member.remove') && !itsMe;
  return (
    <tr>
      <td className="min-w-56">
        <span className="flex items-center gap-3">
          <Avatar person={member} size="md" />
          <span className="grid min-w-0">
            <span className="truncate font-medium">
              {displayName}
              {itsMe ? <span className="font-normal text-ink-soft"> (you)</span> : null}
            </span>
            {email ? <span className="truncate text-ink-soft">{email}</span> : null}
          </span>
        </span>
      </td>
      <td className="w-48">
        {/* Its text lines up with the head of the column. */}
        <div className="-ml-2">
          <Picker
            label={`Role of ${displayName}`}
            look="plain"
            disabled={!mayUpdate || status === 'removed' || setRole.isPending}
            value={role.id}
            options={
              roles.length > 0
                ? roles.map(({ id, name, description }) => ({ value: id, label: name, hint: description }))
                : [{ value: role.id, label: role.name }]
            }
            onChange={(roleId) => {
              if (roleId !== role.id) setRole.mutate(roleId);
            }}
          />
        </div>
      </td>
      <td className="whitespace-nowrap text-ink-soft">{formatMomentDay(joinedAt)}</td>
      <td className="w-12">
        {status !== 'removed' && (mayUpdate || mayRemove) ? (
          <Menu
            trigger={
              <IconButton label={`Actions for ${displayName}`}>
                <MoreHorizontal />
              </IconButton>
            }
          >
            {mayUpdate ? (
              <MenuItem
                onClick={() => {
                  setStatus.mutate(status === 'active' ? 'suspended' : 'active');
                }}
              >
                {status === 'active' ? <UserRoundX aria-hidden /> : <UserRoundCheck aria-hidden />}
                {status === 'active' ? 'Suspend' : 'Let back in'}
              </MenuItem>
            ) : null}
            {mayRemove ? (
              <MenuItem danger onClick={removing.show}>
                <UserMinus aria-hidden />
                Remove
              </MenuItem>
            ) : null}
          </Menu>
        ) : null}
        <Confirm
          {...removing}
          title={`Remove ${displayName}?`}
          confirmLabel="Remove member"
          danger
          pending={remove.isPending}
          onConfirm={() => {
            remove.mutate();
          }}
        >
          <p>
            They lose access to {org.name} at once. Their open tasks are assigned to nobody, and everything
            they wrote stays. To bring them back, invite them again.
          </p>
        </Confirm>
      </td>
    </tr>
  );
}
