import type { ReactNode } from 'react';
import Link from 'next/link';

import { publicConfig } from '@/lib/config';
import { Logo } from '@/ui/logo';
import { Title } from '@/ui/title';

interface AuthPageProps {
  title: string;
  description?: ReactNode;
  footer?: ReactNode;
  children?: ReactNode;
}

export function AuthPage({ title, description, footer, children }: AuthPageProps) {
  return (
    <main className="mx-auto grid min-h-dvh w-full max-w-md content-center gap-6 px-4 py-10">
      <Title text={title} />
      <Link href="/" className="flex w-fit items-center gap-2 rounded-sm font-semibold">
        <Logo />
        {publicConfig().appName}
      </Link>
      <div className="grid gap-5 rounded-lg border border-line bg-panel p-5 shadow-card sm:p-7">
        <div className="grid gap-1">
          <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
          {description ? <p className="text-pretty text-ink-soft">{description}</p> : null}
        </div>
        {children}
      </div>
      {footer ? <div className="text-ink-soft">{footer}</div> : null}
    </main>
  );
}
