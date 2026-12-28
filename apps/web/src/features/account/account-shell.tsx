import type { ReactNode } from 'react';

import { LinkTabs } from '@/ui/tabs';
import { PlainShell } from '../org/plain-shell';

export function AccountShell({ children }: { children: ReactNode }) {
  return (
    <PlainShell>
      <div className="grid gap-8 px-4 py-6 sm:px-6">
        <div className="grid gap-2 border-b border-line">
          <h1 className="text-xl font-semibold tracking-tight">Your account</h1>
          <LinkTabs
            label="Your account"
            tabs={[
              { href: '/account/profile', label: 'Profile' },
              { href: '/account/security', label: 'Security' },
            ]}
          />
        </div>
        {children}
      </div>
    </PlainShell>
  );
}
