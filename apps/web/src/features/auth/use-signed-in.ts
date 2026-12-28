'use client';

import { useRouter, useSearchParams } from 'next/navigation';
import { useEffect } from 'react';

import { safePath } from '@/lib/navigation';
import { useServices, useSession } from '@/services';

/** Sends people on who are signed in, or have just done so. */
export function useGoOnWhenSignedIn(): void {
  const { session } = useServices();
  const { status } = useSession();
  const router = useRouter();
  const next = useSearchParams().get('next');
  useEffect(() => {
    if (status === 'signed_in') router.replace(safePath(next, window.location.origin));
    // Failing to find out is no reason to disturb someone who is about to sign in anyway.
    if (status === 'unknown') session.token().catch(() => null);
  }, [status, next, router, session]);
}
