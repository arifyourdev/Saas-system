'use client';

import { createOrganizationSchema } from '@saas/contracts';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, Plus } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';

import { ok } from '@/api/client';
import { keys } from '@/api/keys';
import { useAction } from '@/api/use-action';
import { formatMomentDay } from '@/lib/format';
import { useApi, useServices } from '@/services';
import { Button } from '@/ui/button';
import { Dialog, useOpen } from '@/ui/dialog';
import { TextField } from '@/ui/field';
import { Form, orLeftOut } from '@/ui/form';
import { Empty, Loaded } from '@/ui/loaded';
import { Page, Row, Rows, Section } from '@/ui/page';
import { useOrganizations } from './organizations';

export function OrganizationsPage() {
  const organizations = useOrganizations();
  const creating = useOpen();
  const create = (
    <Button look="primary" onClick={creating.show}>
      <Plus aria-hidden />
      New organization
    </Button>
  );
  return (
    <Page title="Organizations" width="text" actions={create}>
      <Invitations />
      <Loaded query={organizations}>
        {(list) =>
          list.length === 0 ? (
            <Empty title="You are not in an organization yet">
              Create one for your team, or ask a colleague to invite you. Invitations to your email address
              show up here.
            </Empty>
          ) : (
            <Rows label="Your organizations">
              {list.map(({ id, name }) => (
                <li key={id}>
                  <Link
                    href={`/orgs/${id}`}
                    className="flex min-h-13 items-center justify-between gap-4 px-4 font-medium -outline-offset-2 hover:bg-hover"
                  >
                    <span className="truncate">{name}</span>
                    <ChevronRight aria-hidden className="size-4 shrink-0 text-ink-soft" />
                  </Link>
                </li>
              ))}
            </Rows>
          )
        }
      </Loaded>
      <CreateOrganization {...creating} />
    </Page>
  );
}

function Invitations() {
  const { toasts } = useServices();
  const api = useApi();
  const router = useRouter();
  const invitations = useQuery({
    queryKey: keys.myInvitations,
    queryFn: () => ok(api.GET('/v1/me/invitations')),
  });
  const accept = useAction({
    run: (api, invitationId: string) =>
      ok(api.POST('/v1/me/invitations/{invitationId}/accept', { params: { path: { invitationId } } })),
    stale: [keys.organizations, keys.myInvitations],
    onDone: ({ id, name }) => {
      toasts.good(`Welcome to ${name}`);
      router.push(`/orgs/${id}`);
    },
  });
  const list = invitations.data?.data ?? [];
  if (list.length === 0) return null;
  return (
    <Section title="Invitations for you">
      <Rows label="Invitations for you">
        {list.map(({ id, organizationName, invitedBy, roleName, expiresAt }) => (
          <Row key={id} className="justify-between py-3">
            <div className="min-w-0">
              <p className="truncate font-medium">{organizationName}</p>
              <p className="text-ink-soft">
                From {invitedBy}, as {roleName}. Open until {formatMomentDay(expiresAt)}.
              </p>
            </div>
            <Button
              look="primary"
              size="sm"
              pending={accept.isPending && accept.variables === id}
              onClick={() => {
                accept.mutate(id);
              }}
            >
              Join
            </Button>
          </Row>
        ))}
      </Rows>
    </Section>
  );
}

function CreateOrganization({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const create = useAction({
    run: (api, body: { name: string; slug?: string }) => ok(api.POST('/v1/orgs', { body })),
    stale: [keys.organizations],
    onDone: ({ id }) => {
      router.push(`/orgs/${id}`);
    },
    quiet: true,
  });
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title="New organization"
      description="A place for one company or team, with its own members, projects and plan."
    >
      <Form
        schema={createOrganizationSchema}
        prepare={({ name, slug }) => ({ name, slug: orLeftOut(slug) })}
        submitLabel="Create organization"
        submit={create.mutateAsync}
      >
        <TextField name="name" label="Name" autoFocus autoComplete="organization" />
        <TextField
          name="slug"
          label="Short name"
          hint="Lower-case letters, digits and hyphens. We make one from the name if you leave it empty. It cannot be changed later."
        />
      </Form>
    </Dialog>
  );
}
