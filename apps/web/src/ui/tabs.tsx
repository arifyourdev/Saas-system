'use client';

import { clsx } from 'clsx';
import Link from 'next/link';
import { usePathname } from 'next/navigation';

/** On a narrow screen the row scrolls, and the tab one is on must not be outside of it. */
function showInRow(tab: HTMLElement | null): void {
  const row = tab?.parentElement;
  if (tab && row) row.scrollLeft = tab.offsetLeft - (row.clientWidth - tab.clientWidth) / 2;
}

/** Tabs with an address each, so that they can be shared and the back button works. */
export function LinkTabs({ label, tabs }: { label: string; tabs: { href: string; label: string }[] }) {
  const path = usePathname();
  return (
    <nav aria-label={label} className="relative -mb-px flex gap-1 overflow-x-auto">
      {tabs.map(({ href, label: name }) => {
        const current = path === href || path.startsWith(`${href}/`);
        return (
          <Link
            key={href}
            href={href}
            aria-current={current ? 'page' : undefined}
            ref={current ? showInRow : undefined}
            className={clsx(
              'border-b-2 px-2.5 py-2 font-medium whitespace-nowrap -outline-offset-2 pointer-coarse:py-3',
              current ? 'border-brand-ink text-ink' : 'border-transparent text-ink-soft hover:text-ink',
            )}
          >
            {name}
          </Link>
        );
      })}
    </nav>
  );
}
