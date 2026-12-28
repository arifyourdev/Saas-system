'use client';

import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useEffect } from 'react';

import { ok } from '@/api/client';
import { keys } from '@/api/keys';
import { isProblem } from '@/api/problem';
import { useAction } from '@/api/use-action';
import { formatMomentDay } from '@/lib/format';
import { signInPath, useLinkToken } from '@/lib/navigation';
import { useServices, useSession } from '@/services';
import { Button, ButtonLink } from '@/ui/button';
import { Loaded, Skeleton } from '@/ui/loaded';
import { Notice } from '@/ui/notice';

export function AcceptInvitation() {
  const { api, session, toasts } = useServices();
  const { status } = useSession();
  const router = useRouter();
  const token = useLinkToken();
  const preview = useQuery({
    queryKey: ['invitation-preview', token],
    queryFn: () => ok(api.POST('/v1/invitations/preview', { body: { token: token ?? '' } })),
    enabled: typeof token === 'string',
  });
  const profile = useQuery({
    queryKey: keys.me,
    queryFn: () => ok(api.GET('/v1/me')),
    enabled: status === 'signed_in',
  });
  const accept = useAction({
    run: (api) => ok(api.POST('/v1/invitations/accept', { body: { token: token ?? '' } })),
    stale: [keys.organizations, keys.myInvitations],
    onDone: ({ id, name }) => {
      toasts.good(`Welcome to ${name}`);
      router.replace(`/orgs/${id}`);
    },
  });
  useEffect(() => {
    if (status === 'unknown') session.token().catch(() => null);
  }, [status, session]);

  if (token === undefined) return <Skeleton rows={2} />;
  if (token === null || isProblem(preview.error, 'invalid_link')) {
    return (
      <Notice tone="warn" action={<ButtonLink href="/start">Continue</ButtonLink>}>
        This invitation was already used, was withdrawn, or is too old. If you have an account, sign in: open
        invitations to your address are listed there. Otherwise ask for a new one.
      </Notice>
    );
  }
  return (
    <Loaded query={preview} skeleton={<Skeleton rows={2} />}>
      {({ organizationName, invitedBy, roleName, email, expiresAt }) => (
        <div className="grid gap-5">
          <p className="text-pretty">
            <strong>{invitedBy}</strong> invites <strong className="wrap-anywhere">{email}</strong> to join{' '}
            <strong>{organizationName}</strong> as {roleName}. The invitation is open until{' '}
            {formatMomentDay(expiresAt)}.
          </p>
          {status === 'signed_in' ? (
            <Loaded query={profile} skeleton={<Skeleton />}>
              {(me) =>
                me.email === email ? (
                  <Button
                    look="primary"
                    pending={accept.isPending}
                    onClick={() => {
                      accept.mutate();
                    }}
                  >
                    Join {organizationName}
                  </Button>
                ) : (
                  // A forwarded email must not let its reader in, so the API would refuse this anyway.
                  <Notice
                    tone="warn"
                    action={
                      <Button size="sm" onClick={() => void session.signOut()}>
                        Sign out
                      </Button>
                    }
                  >
                    You are signed in as {me.email}. Sign in with the invited address to join.
                  </Notice>
                )
              }
            </Loaded>
          ) : (
            <div className="grid gap-3">
              <div className="flex flex-wrap gap-2">
                <ButtonLink look="primary" href={`/register?email=${encodeURIComponent(email)}`}>
                  Create an account
                </ButtonLink>
                <ButtonLink href={signInPath('/orgs')}>I have an account</ButtonLink>
              </div>
              <p className="text-ink-soft">
                Use this email address. Once you are signed in, the invitation is waiting for you there.
              </p>
            </div>
          )}
        </div>
      )}
    </Loaded>
  );
}
