'use client';

import { CSPProvider } from '@base-ui/react/csp-provider';
import { Tooltip } from '@base-ui/react/tooltip';
import type { ReactNode } from 'react';

import type { PublicConfig } from '@/lib/config';
import { ServicesProvider } from '@/services';
import { ConfirmIdentity } from '@/session/confirm-identity';
import { Toaster } from '@/ui/toaster';

export function Providers({
  config,
  nonce,
  children,
}: {
  config: PublicConfig;
  nonce?: string;
  children: ReactNode;
}) {
  return (
    <CSPProvider nonce={nonce}>
      <ServicesProvider config={config}>
        <Tooltip.Provider delay={500}>
          {children}
          <ConfirmIdentity />
          <Toaster />
        </Tooltip.Provider>
      </ServicesProvider>
    </CSPProvider>
  );
}
