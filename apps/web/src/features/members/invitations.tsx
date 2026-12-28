'use client';

import { createInvitationSchema, type Invitation } from '@saas/contracts';
import { Mail } from 'lucide-react';
import { useState } from 'react';

import { ok } from '@/api/client';
import { isProblem } from '@/api/problem';
import { useAction } from '@/api/use-action';
import { useList } from '@/api/use-list';
import { formatMomentDay } from '@/lib/format';
import { Button } from '@/ui/button';
import { Dialog } from '@/ui/dialog';
import { EmailField } from '@/ui/field';
import { Form } from '@/ui/form';
import { Loaded, More } from '@/ui/loaded';
import { Row, Rows, Section } from '@/ui/page';
import { PickerField } from '@/ui/picker';
import { LimitReached } from '../billing/limit-reached';
import { useOrg } from '../org/org-context';

export function Invitations() {
  const { orgId, keys } = useOrg();
  const invitations = useList<Invitation>(keys.invitations, (api, cursor) =>
    ok(
      api.GET('/v1/orgs/{orgId}/invitations', { params: { path: { orgId }, query: { cursor, limit: 50 } } }),
    ),
  );
  if (invitations.data?.length === 0) return null;
  return (
    <Section
      title="Open invitations"
      description="Each takes a seat of the plan until it is accepted, withdrawn or too old."
    >
      <Loaded query={invitations}>
        {(list) => (
          <Rows label="Open invitations">
            {list.map((invitation) => (
              <Entry key={invitation.id} invitation={invitation} />
            ))}
          </Rows>
        )}
      </Loaded>
      <More query={invitations} />
    </Section>
  );
}

function Entry({ invitation }: { invitation: Invitation }) {
  const { orgId, keys } = useOrg();
  const { id, email, role, invitedBy, expiresAt } = invitation;
  const params = { path: { orgId, invitationId: id } };
  const stale = [keys.invitations, keys.usage];
  const resend = useAction({
    run: (api) => ok(api.POST('/v1/orgs/{orgId}/invitations/{invitationId}/resend', { params })),
    stale,
    done: `Sent again to ${email}. The earlier link no longer works`,
  });
  const revoke = useAction({
    run: (api) => ok(api.DELETE('/v1/orgs/{orgId}/invitations/{invitationId}', { params })),
    stale,
    done: `The invitation of ${email} is withdrawn`,
  });
  return (
    <Row className="py-2.5">
      <span
        aria-hidden
        className="grid size-8 shrink-0 place-items-center rounded-full border border-dashed border-line-strong text-ink-soft"
      >
        <Mail className="size-4" />
      </span>
      <div className="min-w-0 flex-1 basis-60">
        <p className="truncate font-medium">{email}</p>
        <p className="text-ink-soft">
          {role.name}, invited by {invitedBy.displayName}, open until {formatMomentDay(expiresAt)}
        </p>
      </div>
      <Button
        size="sm"
        pending={resend.isPending}
        onClick={() => {
          resend.mutate();
        }}
      >
        Send again
      </Button>
      <Button
        size="sm"
        look="quiet"
        pending={revoke.isPending}
        onClick={() => {
          revoke.mutate();
        }}
      >
        Withdraw
      </Button>
    </Row>
  );
}

interface InviteProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  roles: { id: string; name: string; description: string }[];
}

export function InviteDialog({ open, onOpenChange, roles }: InviteProps) {
  const { orgId, org, keys } = useOrg();
  const [chosen, setChosen] = useState<string | null>(null);
  const roleId = chosen ?? roles.find(({ name }) => name === 'Member')?.id ?? roles[0]?.id ?? null;
  const invite = useAction({
    run: (api, body: { email: string; roleId: string }) =>
      ok(api.POST('/v1/orgs/{orgId}/invitations', { params: { path: { orgId } }, body })),
    stale: [keys.invitations, keys.usage],
    done: ({ email }) => `${email} is invited`,
    onDone: () => {
      onOpenChange(false);
    },
    quiet: true,
  });
  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      title={`Invite to ${org.name}`}
      description="They get an email with a link, which works for 7 days."
    >
      <Form
        schema={createInvitationSchema}
        prepare={({ email }) => ({ email, roleId })}
        submitLabel="Send invitation"
        submit={invite.mutateAsync}
        describe={(error) => (isProblem(error, 'limit_reached') ? <LimitReached error={error} /> : null)}
      >
        <EmailField name="email" label="Email address" autoFocus autoComplete="off" />
        <PickerField
          name="roleId"
          label="Role"
          options={roles.map(({ id, name, description }) => ({ value: id, label: name, hint: description }))}
          value={roleId}
          onChange={setChosen}
        />
      </Form>
    </Dialog>
  );
}
