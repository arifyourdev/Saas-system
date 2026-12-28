import Link from 'next/link';
import type { ReactNode } from 'react';

import { publicConfig } from '@/lib/config';
import { ButtonLink } from '@/ui/button';
import { Logo } from '@/ui/logo';

/** Around the pages that anyone can read. */
export function PublicShell({ children }: { children: ReactNode }) {
  const { appName } = publicConfig();
  return (
    <div className="flex min-h-dvh flex-col">
      <header className="sticky top-0 z-20 border-b border-line bg-page">
        <div className="mx-auto flex h-16 w-full max-w-6xl items-center gap-1 px-4 sm:px-6">
          <Link href="/" className="mr-auto flex items-center gap-2 rounded-sm text-base font-semibold">
            <Logo />
            {appName}
          </Link>
          <nav aria-label="Main" className="flex items-center gap-1">
            <ButtonLink look="quiet" href="/pricing">
              Pricing
            </ButtonLink>
            <ButtonLink look="quiet" href="/login">
              Sign in
            </ButtonLink>
            <ButtonLink look="primary" href="/register" className="max-sm:hidden">
              Create an account
            </ButtonLink>
          </nav>
        </div>
      </header>
      <main className="flex-1 bg-linear-to-b from-chrome to-page to-60%">
        <div className="mx-auto w-full max-w-6xl px-4 pb-20 sm:px-6">{children}</div>
      </main>
      <footer className="border-t border-line bg-chrome">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-6 text-ink-soft sm:px-6">
          <span className="mr-auto">{appName}</span>
          <Link href="/pricing" className="hover:text-ink">
            Pricing
          </Link>
          <Link href="/login" className="hover:text-ink">
            Sign in
          </Link>
        </div>
      </footer>
    </div>
  );
}
