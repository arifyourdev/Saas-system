'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect, useState } from 'react';

import { keys } from '@/api/keys';
import { describeError } from '@/api/problem';
import { useServices } from '@/services';
import { ButtonLink } from '@/ui/button';
import { Notice } from '@/ui/notice';

const reasons: Record<string, string> = {
  cancelled: 'You cancelled the sign-in.',
  email_not_verified: 'That account has no confirmed email address. Confirm it there first, and try again.',
  account_exists:
    'There is already an account with this email address. Sign in to it, and then connect the other one under your account settings.',
  already_linked: 'That account is already connected to another account here.',
  failed: 'Signing in did not work. Try again.',
};

/** Where Google or GitHub sent the browser back to, by way of the API. The session is in a cookie by now. */
export function OAuthResult() {
  const { session } = useServices();
  const queryClient = useQueryClient();
  const router = useRouter();
  const params = useSearchParams();
  const status = params.get('status');
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    if (status === 'mfa_required') router.replace('/login?step=code');
    if (status === 'linked') {
      void queryClient.invalidateQueries({ queryKey: keys.me });
      router.replace('/account/security');
    }
    if (status !== 'signed_in') return;
    session.renew().then(
      (token) => {
        if (token) router.replace('/start');
        else setFailure(reasons['failed'] ?? null);
      },
      (error: unknown) => {
        setFailure(describeError(error));
      },
    );
  }, [status, router, queryClient, session]);

  const message =
    failure ?? (status === 'error' ? (reasons[params.get('code') ?? ''] ?? reasons['failed']) : null);
  if (!message) return <p role="status">One moment…</p>;
  return (
    <Notice tone="bad" announce action={<ButtonLink href="/login">Back to sign in</ButtonLink>}>
      {message}
    </Notice>
  );
}
