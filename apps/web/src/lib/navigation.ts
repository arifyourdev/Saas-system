'use client';

import { useSyncExternalStore } from 'react';

/** Where to go after signing in. Only within this site, or a link to our sign-in page could lead people anywhere. */
export function safePath(next: string | null, origin: string): string {
  if (!next?.startsWith('/')) return '/start';
  const url = URL.parse(next, origin);
  return url?.origin === origin ? url.pathname + url.search : '/start';
}

export const signInPath = (next: string): string => `/login?next=${encodeURIComponent(next)}`;

const onHashChange = (listener: () => void) => {
  window.addEventListener('hashchange', listener);
  return () => {
    window.removeEventListener('hashchange', listener);
  };
};

/**
 * The secret of a link in an email. It comes after a #, which browsers do not send to servers. Undefined until the
 * page runs in the browser, null if there is none.
 */
export function useLinkToken(): string | null | undefined {
  const hash = useSyncExternalStore<string | undefined>(
    onHashChange,
    () => window.location.hash,
    () => undefined,
  );
  return hash === undefined ? undefined : new URLSearchParams(hash.slice(1)).get('token');
}
