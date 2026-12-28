'use client';

import { createTeamSchema, updateTeamSchema, type Team } from '@saas/contracts';
import { clsx } from 'clsx';
import { Plus, UsersRound } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { ifVersion, ok } from '@/api/client';
import { useAction } from '@/api/use-action';
import { useList } from '@/api/use-list';
import { plural } from '@/lib/format';
import { useDebounced } from '@/lib/use-debounced';
import { Button } from '@/ui/button';
import { colorOf } from '@/ui/color-of';
import { Dialog, useOpen } from '@/ui/dialog';
import { TextAreaField, TextField } from '@/ui/field';
import { Form } from '@/ui/form';
import { Empty, Loaded, More } from '@/ui/loaded';
import { Page, Rows } from '@/ui/page';
import { SearchInput } from '@/ui/search-input';
import { useOrg } from '../org/org-context';

export function TeamsPage() {
  const { orgId, can, keys } = useOrg();
  const creating = useOpen();
  const [text, setText] = useState('');
  const q = useDebounced(text.trim()) || undefined;
  const teams = useList<Team>(
    [...keys.teams, 'list', q],
    (api, cursor) =>
      ok(api.GET('/v1/orgs/{orgId}/teams', { params: { path: { orgId }, query: { q, cursor, limit: 50 } } })),
    { keepPrevious: true },
  );
  const create = can('team.manage') ? (
    <Button look="primary" onClick={creating.show}>
      <Plus aria-hidden />
      New team
    </Button>
  ) : null;
  return (
    <Page title="Teams" width="text" actions={create}>
      <div className="grid gap-4">
        <SearchInput label="Search teams" value={text} onChange={setText} />
        <Loaded query={teams}>
          {(list) =>
            list.length === 0 ? (
              q ? (
                <Empty title="No team matches" />
              ) : (
                <Empty title="No teams yet" action={create}>
                  Add a whole team to a project at once. Who joins the team later gets the same access.
                </Empty>
              )
            ) : (
              <Rows label="Teams">
                {list.map(({ id, name, description, memberCount }) => (
                  <li key={id}>
                    <Link
                      href={`/orgs/${orgId}/teams/${id}`}
                      className="flex min-h-14 items-center gap-3 px-4 py-2 -outline-offset-2 hover:bg-hover"
                    >
                      <span
                        aria-hidden
                        className={clsx(
                          'grid size-9 shrink-0 place-items-center rounded-lg text-white',
                          colorOf(id),
                        )}
                      >
                        <UsersRound className="size-4.5" />
                      </span>
                      <span className="grid min-w-0 flex-1">
                        <span className="truncate font-medium">{name}</span>
                        {description ? <span className="truncate text-ink-soft">{description}</span> : null}
                      </span>
                      <span className="whitespace-nowrap text-ink-soft">{plural(memberCount, 'member')}</span>
                    </Link>
                  </li>
                ))}
              </Rows>
            )
          }
        </Loaded>
        <More query={teams} />
      </div>
      <TeamDialog {...creating} />
    </Page>
  );
}

interface TeamDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  team?: Team;
}

export function TeamDialog({ open, onOpenChange, team }: TeamDialogProps) {
  const { orgId, keys } = useOrg();
  const router = useRouter();
  const save = useAction({
    run: (api, body: { name: string; description: string }) =>
      team
        ? ok(
            api.PATCH('/v1/orgs/{orgId}/teams/{teamId}', {
              params: { path: { orgId, teamId: team.id }, header: ifVersion(team.version) },
              body,
            }),
          )
        : ok(api.POST('/v1/orgs/{orgId}/teams', { params: { path: { orgId } }, body })),
    stale: [keys.teams],
    onDone: ({ id }) => {
      onOpenChange(false);
      // An empty team needs members next.
      if (!team) router.push(`/orgs/${orgId}/teams/${id}`);
    },
    quiet: true,
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={team ? 'Edit team' : 'New team'}>
      <Form
        schema={team ? updateTeamSchema.required({ name: true }) : createTeamSchema}
        submitLabel={team ? 'Save' : 'Create team'}
        submit={({ name, description = '' }) => save.mutateAsync({ name, description })}
      >
        <TextField name="name" label="Name" autoFocus defaultValue={team?.name} placeholder="Design" />
        <TextAreaField name="description" label="Description" rows={3} defaultValue={team?.description} />
      </Form>
    </Dialog>
  );
}
