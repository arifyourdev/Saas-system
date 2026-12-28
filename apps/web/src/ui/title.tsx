'use client';

import { useServices } from '@/services';

/** The name of the tab. Exactly one per page, so it is never part of a panel or dialog. */
export function Title({ text }: { text?: string }) {
  const { appName } = useServices().config;
  return <title>{text ? `${text} · ${appName}` : appName}</title>;
}
