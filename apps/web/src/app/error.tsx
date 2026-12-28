'use client';

import { useEffect } from 'react';

import { Button } from '@/ui/button';

/** For mistakes in this app. A refusal or a lost connection is handled where it happens. */
export default function ErrorPage({ error, retry }: { error: unknown; retry: () => void }) {
  const digest = error instanceof Error && 'digest' in error ? String(error.digest) : null;
  useEffect(() => {
    // eslint-disable-next-line no-console -- Nobody else hears about it. The browser tests fail on it too.
    console.error(error);
  }, [error]);
  return (
    <main className="mx-auto grid w-full max-w-md gap-4 px-4 py-24">
      <h1 className="text-xl font-semibold tracking-tight">Something went wrong in this page</h1>
      <p className="text-pretty text-ink-soft">
        What you saved is safe. Try again, and reload the page if that does not help.
        {digest ? ` Reference: ${digest}` : null}
      </p>
      <div className="flex gap-2">
        <Button look="primary" onClick={retry}>
          Try again
        </Button>
      </div>
    </main>
  );
}
