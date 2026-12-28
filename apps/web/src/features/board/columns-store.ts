'use client';

import { create } from 'zustand';
import { persist } from 'zustand/middleware';

interface Collapsed {
  ids: string[];
  toggle: (statusId: string) => void;
}

/** Columns that this person folded away, on this device. */
export const useCollapsed = create<Collapsed>()(
  persist(
    (set) => ({
      ids: [],
      toggle: (statusId) => {
        set(({ ids }) => ({
          ids: ids.includes(statusId) ? ids.filter((id) => id !== statusId) : [...ids, statusId].slice(-200),
        }));
      },
    }),
    { name: 'collapsed-columns', partialize: ({ ids }) => ({ ids }) },
  ),
);
