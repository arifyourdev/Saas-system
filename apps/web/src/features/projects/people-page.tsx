'use client';

import type { Person, ProjectMember, ProjectTeam } from '@saas/contracts';
import { X } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import { ok } from '@/api/client';
import { useAction } from '@/api/use-action';
import { useList } from '@/api/use-list';
import { useRoles } from '@/features/roles/queries';
import { useTeams } from '@/features/teams/queries';
import { PersonName } from '@/ui/avatar';
import { Badge } from '@/ui/badge';
import { Button, IconButton } from '@/ui/button';
import { Empty, Loaded, More } from '@/ui/loaded';
import { Row, Rows, Section } from '@/ui/page';
import { Picker } from '@/ui/picker';
import { useOrg } from '../org/org-context';
import { PersonPicker } from '../people/person-picker';
import { useProjectState } from './project-shell';
import { visibilityNames } from './project-status';

export function PeoplePage() {
  const { project, may } = useProjectState();
  const mayManage = may('project.manage_members');
  return (
    <div className="grid max-w-4xl gap-8 p-4 sm:p-6">
      <Members
        projectId={project.id}
        mayManage={mayManage}
        visibility={visibilityNames[project.visibility]}
      />
      <Teams projectId={project.id} mayManage={mayManage} />
    </div>
  );
}

function useProjectRoles() {
  const roles = useRoles();
  return (roles.data ?? [])
    .filter(({ scope }) => scope === 'project')
    .map(({ id, name, description }) => ({ value: id, label: name, hint: description }));
}

function Members({
  projectId,
  mayManage,
  visibility,
}: {
  projectId: string;
  mayManage: boolean;
  visibility: string;
}) {
  const { orgId, me, keys } = useOrg();
  const roles = useProjectRoles();
  const path = { orgId, projectId };
  const members = useList<ProjectMember>([...keys.project(projectId).people, 'members'], (api, cursor) =>
    ok(
      api.GET('/v1/orgs/{orgId}/projects/{projectId}/members', {
        params: { path, query: { cursor, limit: 50 } },
      }),
    ),
  );
  const stale = [keys.project(projectId).people, keys.project(projectId).detail, keys.projects];
  const set = useAction({
    run: (api, { userId, roleId }: { userId: string; roleId: string }) =>
      ok(
        api.PUT('/v1/orgs/{orgId}/projects/{projectId}/members/{userId}', {
          params: { path: { ...path, userId } },
          body: { roleId },
        }),
      ),
    stale,
  });
  const remove = useAction({
    run: (api, userId: string) =>
      ok(
        api.DELETE('/v1/orgs/{orgId}/projects/{projectId}/members/{userId}', {
          params: { path: { ...path, userId } },
        }),
      ),
    stale,
  });
  return (
    <Section
      title="Members"
      description={`${visibility}. A role here decides what someone may do in this project.`}
    >
      {mayManage ? (
        <AddOne<Person>
          roles={roles}
          pending={set.isPending}
          render={(person, choose) => (
            <PersonPicker
              label="Person to add"
              nobody="Choose a person"
              required
              value={person}
              without={members.data?.map(({ userId }) => userId)}
              onChange={choose}
            />
          )}
          onAdd={({ userId }, roleId, done) => {
            set.mutate({ userId, roleId }, { onSuccess: done });
          }}
        />
      ) : null}
      <Loaded query={members}>
        {(list) =>
          list.length === 0 ? (
            <Empty title="Nobody has a role here yet" />
          ) : (
            <Rows label="Members">
              {list.map((member) => (
                <Row key={member.userId}>
                  <div className="min-w-0 flex-1 basis-48">
                    <PersonName person={member} />
                  </div>
                  {member.status === 'active' ? null : (
                    <Badge tone="warn">Cannot sign in to this organization</Badge>
                  )}
                  <div className="w-44">
                    <Picker
                      label={`Role of ${member.displayName}`}
                      look="plain"
                      disabled={!mayManage}
                      options={
                        roles.length > 0 ? roles : [{ value: member.role.id, label: member.role.name }]
                      }
                      value={member.role.id}
                      onChange={(roleId) => {
                        set.mutate({ userId: member.userId, roleId });
                      }}
                    />
                  </div>
                  {mayManage || member.userId === me.userId ? (
                    <IconButton
                      label={
                        member.userId === me.userId ? 'Leave this project' : `Remove ${member.displayName}`
                      }
                      pending={remove.isPending && remove.variables === member.userId}
                      onClick={() => {
                        remove.mutate(member.userId);
                      }}
                    >
                      <X />
                    </IconButton>
                  ) : null}
                </Row>
              ))}
            </Rows>
          )
        }
      </Loaded>
      <More query={members} />
    </Section>
  );
}

function Teams({ projectId, mayManage }: { projectId: string; mayManage: boolean }) {
  const { orgId, keys } = useOrg();
  const roles = useProjectRoles();
  const allTeams = useTeams(mayManage);
  const path = { orgId, projectId };
  const teams = useList<ProjectTeam>([...keys.project(projectId).people, 'teams'], (api, cursor) =>
    ok(
      api.GET('/v1/orgs/{orgId}/projects/{projectId}/teams', {
        params: { path, query: { cursor, limit: 50 } },
      }),
    ),
  );
  const stale = [keys.project(projectId).people, keys.project(projectId).detail, keys.projects];
  const set = useAction({
    run: (api, { teamId, roleId }: { teamId: string; roleId: string }) =>
      ok(
        api.PUT('/v1/orgs/{orgId}/projects/{projectId}/teams/{teamId}', {
          params: { path: { ...path, teamId } },
          body: { roleId },
        }),
      ),
    stale,
  });
  const remove = useAction({
    run: (api, teamId: string) =>
      ok(
        api.DELETE('/v1/orgs/{orgId}/projects/{projectId}/teams/{teamId}', {
          params: { path: { ...path, teamId } },
        }),
      ),
    stale,
  });
  const present = new Set(teams.data?.map(({ teamId }) => teamId));
  const free = (allTeams.data ?? []).filter(({ id }) => !present.has(id));
  return (
    <Section
      title="Teams"
      description="Everyone in a team gets its role here, also those who join the team later."
    >
      {mayManage && free.length > 0 ? (
        <AddOne<{ id: string }>
          roles={roles}
          pending={set.isPending}
          render={(team, choose) => (
            <Picker
              label="Team to add"
              placeholder="Choose a team"
              searchable
              value={team?.id ?? null}
              options={free.map(({ id, name }) => ({ value: id, label: name }))}
              onChange={(id) => {
                choose({ id });
              }}
            />
          )}
          onAdd={({ id }, roleId, done) => {
            set.mutate({ teamId: id, roleId }, { onSuccess: done });
          }}
        />
      ) : null}
      <Loaded query={teams}>
        {(list) =>
          list.length === 0 ? (
            <Empty title="No team has a role here" />
          ) : (
            <Rows label="Teams">
              {list.map(({ teamId, name, role }) => (
                <Row key={teamId}>
                  <span className="min-w-0 flex-1 basis-48 truncate">{name}</span>
                  <div className="w-44">
                    <Picker
                      label={`Role of ${name}`}
                      look="plain"
                      disabled={!mayManage}
                      options={roles.length > 0 ? roles : [{ value: role.id, label: role.name }]}
                      value={role.id}
                      onChange={(roleId) => {
                        set.mutate({ teamId, roleId });
                      }}
                    />
                  </div>
                  {mayManage ? (
                    <IconButton
                      label={`Remove ${name}`}
                      pending={remove.isPending && remove.variables === teamId}
                      onClick={() => {
                        remove.mutate(teamId);
                      }}
                    >
                      <X />
                    </IconButton>
                  ) : null}
                </Row>
              ))}
            </Rows>
          )
        }
      </Loaded>
      <More query={teams} />
    </Section>
  );
}

interface AddOneProps<T> {
  roles: { value: string; label: string; hint: string }[];
  pending: boolean;
  render: (chosen: T | null, choose: (value: T | null) => void) => ReactNode;
  onAdd: (chosen: T, roleId: string, done: () => void) => void;
}

function AddOne<T>({ roles, pending, render, onAdd }: AddOneProps<T>) {
  const [chosen, setChosen] = useState<T | null>(null);
  const [roleId, setRoleId] = useState<string | null>(null);
  // The one that does the work, not the one that runs the project.
  const usual = roles.find(({ label }) => label === 'Developer') ?? roles[0];
  const role = roleId ?? usual?.value ?? null;
  return (
    <div className="flex flex-wrap items-center gap-2">
      <div className="w-60">{render(chosen, setChosen)}</div>
      <div className="w-48">
        <Picker label="Role to give" options={roles} value={role} onChange={setRoleId}>
          <span className="truncate">{roles.find(({ value }) => value === role)?.label ?? 'Role'}</span>
        </Picker>
      </div>
      <Button
        disabled={chosen === null || role === null}
        pending={pending}
        onClick={() => {
          if (chosen === null || role === null) return;
          onAdd(chosen, role, () => {
            setChosen(null);
          });
        }}
      >
        Add
      </Button>
    </div>
  );
}
