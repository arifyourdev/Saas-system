'use client';

import dynamic from 'next/dynamic';

import { Skeleton } from '@/ui/loaded';

/** With the parser, which most pages do not need. */
export const Answer = dynamic(() => import('./answer-text'), {
  loading: () => <Skeleton rows={3} className="h-4" />,
});
