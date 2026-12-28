'use client';

import { create } from 'zustand';
import { persist } from 'zustand/middleware';

/** Whether this person folded the menu away, on this device. Only on wide screens; elsewhere it opens over the page. */
export const useSidebar = create<{ folded: boolean; toggle: () => void }>()(
  persist(
    (set) => ({
      folded: false,
      toggle: () => {
        set(({ folded }) => ({ folded: !folded }));
      },
    }),
    { name: 'sidebar', partialize: ({ folded }) => ({ folded }) },
  ),
);
