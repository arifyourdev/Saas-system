'use client';

import { usePathname, useRouter } from 'next/navigation';
import { useEffect, useState, type ReactNode } from 'react';

import { describeError } from '@/api/problem';
import { signInPath } from '@/lib/navigation';
import { useServices, useSession } from '@/services';
import { Button } from '@/ui/button';
import { Logo } from '@/ui/logo';
import { Notice } from '@/ui/notice';
import { Title } from '@/ui/title';

/**
 * Around every page that needs someone to be signed in. This only decides what to show: the pages hold no data, and
 * the API checks every request itself.
 */
export function SessionGate({ children }: { children: ReactNode }) {
  const { session } = useServices();
  const state = useSession();
  const router = useRouter();
  const path = usePathname();
  const [failure, setFailure] = useState<string | null>(null);

  useEffect(() => {
    if (state.status === 'signed_out') router.replace(signInPath(path + window.location.search));
    if (state.status === 'unknown' && failure === null) {
      session.token().catch((error: unknown) => {
        setFailure(describeError(error));
      });
    }
  }, [state.status, path, router, session, failure]);

  if (state.status === 'signed_in') return children;
  return (
    <main className="grid min-h-dvh place-items-center p-6">
      <Title />
      {failure ? (
        <Notice
          tone="bad"
          announce
          action={
            <Button
              size="sm"
              onClick={() => {
                setFailure(null);
              }}
            >
              Try again
            </Button>
          }
        >
          {failure}
        </Notice>
      ) : (
        <div role="status">
          <span className="sr-only">Loading</span>
          <Logo className="size-9 animate-pulse" />
        </div>
      )}
    </main>
  );
}
