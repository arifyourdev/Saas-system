import type { ReactNode } from 'react';

import { SessionGate } from '@/session/session-gate';

export default function AppLayout({ children }: { children: ReactNode }) {
  return <SessionGate>{children}</SessionGate>;
}
