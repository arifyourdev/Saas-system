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
    <main className="grid min-h-dvh justify-items-center bg-chrome px-4 py-10">
      <Title text={title} />
      <div className="grid w-full max-w-md content-center gap-6">
        <Link
          href="/"
          className="flex w-fit items-center gap-2.5 justify-self-center rounded-sm text-lg font-semibold tracking-tight"
        >
          <Logo />
          {publicConfig().appName}
        </Link>
        <div className="grid gap-6 rounded-xl border border-line bg-panel p-5 shadow-float sm:p-8">
          <div className="grid gap-1">
            <h1 className="text-2xl font-semibold tracking-tight">{title}</h1>
            {description ? <p className="text-pretty text-ink-soft">{description}</p> : null}
          </div>
          {children}
        </div>
        {footer ? <div className="justify-self-center text-center text-ink-soft">{footer}</div> : null}
      </div>
    </main>
  );
}
