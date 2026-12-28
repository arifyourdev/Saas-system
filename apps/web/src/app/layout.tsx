import { GeistMono } from 'geist/font/mono';
import { GeistSans } from 'geist/font/sans';
import type { Metadata, Viewport } from 'next';
import { cookies, headers } from 'next/headers';
import type { ReactNode } from 'react';

import { publicConfig } from '@/lib/config';
import { readTheme, themeCookie } from '@/lib/theme';
import { Providers } from './providers';
import './globals.css';

/** Every page names itself with Title, because most names come from data that only the browser has. */
export const metadata: Metadata = {
  description: 'Plan projects, share work and see what is next, together with your team.',
};

export const viewport: Viewport = { colorScheme: 'light dark' };

export default async function RootLayout({ children }: { children: ReactNode }) {
  const theme = readTheme((await cookies()).get(themeCookie)?.value);
  const nonce = (await headers()).get('x-nonce') ?? undefined;
  return (
    <html
      lang="en"
      data-theme={theme === 'system' ? undefined : theme}
      className={`${GeistSans.variable} ${GeistMono.variable}`}
    >
      <body>
        <Providers config={publicConfig()} nonce={nonce}>
          <div className="isolate min-h-dvh">{children}</div>
        </Providers>
      </body>
    </html>
  );
}
