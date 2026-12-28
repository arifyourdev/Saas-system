'use client';

import { clsx } from 'clsx';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { ReactNode } from 'react';

/** On a narrow screen the row scrolls, and the tab one is on must not be outside of it. */
function showInRow(tab: HTMLElement | null): void {
  const row = tab?.parentElement;
  if (tab && row) row.scrollLeft = tab.offsetLeft - (row.clientWidth - tab.clientWidth) / 2;
}

/** Tabs with an address each, so that they can be shared and the back button works. */
export function LinkTabs({
  label,
  tabs,
}: {
  label: string;
  tabs: { href: string; label: string; icon?: ReactNode }[];
}) {
  const path = usePathname();
  return (
    <nav aria-label={label} className="relative -mb-px flex gap-1 overflow-x-auto">
      {tabs.map(({ href, label: name, icon }) => {
        const current = path === href || path.startsWith(`${href}/`);
        return (
          <Link
            key={href}
            href={href}
            aria-current={current ? 'page' : undefined}
            ref={current ? showInRow : undefined}
            className={clsx(
              'flex items-center gap-1.5 rounded-t-sm border-b-2 px-2 py-2 font-medium whitespace-nowrap -outline-offset-2 transition-colors duration-100 pointer-coarse:py-3 [&_svg]:size-4',
              current
                ? 'border-brand-ink text-brand-ink'
                : 'border-transparent text-ink-soft hover:border-line-strong/50 hover:text-ink',
            )}
          >
            {icon}
            {name}
          </Link>
        );
      })}
    </nav>
  );
}
