'use client';

import type { TeamMember } from '@saas/contracts';
import { useQuery } from '@tanstack/react-query';
import { X } from 'lucide-react';
import { useRouter } from 'next/navigation';

import { ok } from '@/api/client';
import { useAction } from '@/api/use-action';
import { useList } from '@/api/use-list';
import { useApi } from '@/services';
import { PersonName } from '@/ui/avatar';
import { Badge } from '@/ui/badge';
import { Button, IconButton } from '@/ui/button';
import { Confirm, useOpen } from '@/ui/dialog';
import { Empty, Loaded, More, Skeleton } from '@/ui/loaded';
import { Page, Row, Rows, Section } from '@/ui/page';
import { Title } from '@/ui/title';
import { useOrg } from '../org/org-context';
import { PersonPicker } from '../people/person-picker';
import { TeamDialog } from './teams-page';

export function TeamPage({ teamId }: { teamId: string }) {
  const api = useApi();
  const router = useRouter();
  const { orgId, can, keys } = useOrg();
  const editing = useOpen();
  const removing = useOpen();
  const path = { orgId, teamId };
  const mayManage = can('team.manage');
  const team = useQuery({
    queryKey: keys.team(teamId),
    queryFn: () => ok(api.GET('/v1/orgs/{orgId}/teams/{teamId}', { params: { path } })),
  });
  const members = useList<TeamMember>([...keys.team(teamId), 'members'], (api, cursor) =>
    ok(
      api.GET('/v1/orgs/{orgId}/teams/{teamId}/members', { params: { path, query: { cursor, limit: 50 } } }),
    ),
  );
  const set = useAction({
    run: (api, { userId, isLead }: { userId: string; isLead: boolean }) =>
      ok(
        api.PUT('/v1/orgs/{orgId}/teams/{teamId}/members/{userId}', {
          params: { path: { ...path, userId } },
          body: { isLead },
        }),
      ),
    stale: [keys.teams],
  });
  const removeMember = useAction({
    run: (api, userId: string) =>
      ok(
        api.DELETE('/v1/orgs/{orgId}/teams/{teamId}/members/{userId}', {
          params: { path: { ...path, userId } },
        }),
      ),
    stale: [keys.teams],
  });
  const remove = useAction({
    run: (api) => ok(api.DELETE('/v1/orgs/{orgId}/teams/{teamId}', { params: { path } })),
    done: 'The team is deleted',
    stale: [[...keys.teams, 'list'], [...keys.teams, 'all'], keys.projects],
    onDone: () => {
      router.replace(`/orgs/${orgId}/teams`);
    },
  });
  return (
    <Loaded
      query={team}
      skeleton={
        <div className="p-6">
          <Title />
          <Skeleton rows={4} />
        </div>
      }
    >
      {(data) => (
        <Page
          title={data.name}
          description={data.description}
          width="text"
          actions={
            mayManage ? (
              <>
                <Button onClick={editing.show}>Edit</Button>
                <Button look="danger" onClick={removing.show}>
                  Delete
                </Button>
              </>
            ) : null
          }
        >
          <Section title="Members" description="A lead is someone to turn to. It gives no extra rights.">
            {mayManage ? (
              <div className="max-w-72">
                <PersonPicker
                  label="Add someone"
                  nobody="Add someone"
                  required
                  value={null}
                  without={members.data?.map(({ userId }) => userId)}
                  onChange={(person) => {
                    if (person) set.mutate({ userId: person.userId, isLead: false });
                  }}
                />
              </div>
            ) : null}
            <Loaded query={members}>
              {(list) =>
                list.length === 0 ? (
                  <Empty title="Nobody is in this team yet" />
                ) : (
                  <Rows label="Members">
                    {list.map((member) => (
                      <Row key={member.userId}>
                        <div className="min-w-0 flex-1 basis-40">
                          <PersonName person={member} />
                        </div>
                        {member.status === 'active' ? null : <Badge tone="warn">Suspended</Badge>}
                        {member.isLead ? <Badge tone="brand">Lead</Badge> : null}
                        {mayManage ? (
                          <>
                            <Button
                              size="sm"
                              look="quiet"
                              pending={set.isPending && set.variables.userId === member.userId}
                              onClick={() => {
                                set.mutate({ userId: member.userId, isLead: !member.isLead });
                              }}
                            >
                              {member.isLead ? 'No longer lead' : 'Make lead'}
                            </Button>
                            <IconButton
                              label={`Remove ${member.displayName}`}
                              pending={removeMember.isPending && removeMember.variables === member.userId}
                              onClick={() => {
                                removeMember.mutate(member.userId);
                              }}
                            >
                              <X />
                            </IconButton>
                          </>
                        ) : null}
                      </Row>
                    ))}
                  </Rows>
                )
              }
            </Loaded>
            <More query={members} />
          </Section>
          <TeamDialog key={data.version} {...editing} team={data} />
          <Confirm
            {...removing}
            title={`Delete ${data.name}?`}
            confirmLabel="Delete team"
            danger
            pending={remove.isPending}
            onConfirm={() => {
              remove.mutate();
            }}
          >
            <p>
              Its members lose the access that they have through this team, and keep what they were given
              themselves.
            </p>
          </Confirm>
        </Page>
      )}
    </Loaded>
  );
}
