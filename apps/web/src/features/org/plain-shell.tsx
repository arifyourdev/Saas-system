import Link from 'next/link';
import type { ReactNode } from 'react';

import { UserMenu } from '@/features/account/user-menu';
import { publicConfig } from '@/lib/config';
import { Logo } from '@/ui/logo';

/** For signed-in pages that belong to no organization. */
export function PlainShell({ children }: { children: ReactNode }) {
  return (
    <>
      <header className="flex h-13 items-center justify-between border-b border-line bg-panel px-4 sm:px-6">
        <Link href="/start" className="flex items-center gap-2 rounded-sm font-semibold">
          <Logo />
          {publicConfig().appName}
        </Link>
        <UserMenu />
      </header>
      <main className="mx-auto w-full max-w-3xl">{children}</main>
    </>
  );
}
