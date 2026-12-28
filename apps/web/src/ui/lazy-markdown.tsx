'use client';

import dynamic from 'next/dynamic';

import { Skeleton } from './loaded';

/** The parser is larger than most pages, and many pages show no text. */
export const Markdown = dynamic(() => import('./markdown'), {
  loading: () => <Skeleton rows={2} className="h-4" />,
});
