import Link from 'next/link';

import { publicConfig } from '@/lib/config';
import { ButtonLink } from '@/ui/button';
import { Logo } from '@/ui/logo';
import { Title } from '@/ui/title';

export default function NotFound() {
  return (
    <main className="mx-auto grid min-h-dvh w-full max-w-md content-center gap-5 px-4 py-10">
      <Title text="Page not found" />
      <Link href="/" className="flex w-fit items-center gap-2 rounded-sm font-semibold">
        <Logo />
        {publicConfig().appName}
      </Link>
      <h1 className="text-xl font-semibold tracking-tight">There is no page at this address</h1>
      <p className="text-pretty text-ink-soft">It may have moved, or the address has a typing error.</p>
      <div className="flex gap-2">
        <ButtonLink look="primary" href="/start">
          Go to your work
        </ButtonLink>
      </div>
    </main>
  );
}
