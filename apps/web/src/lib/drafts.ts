'use client';

import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';

interface Drafts {
  texts: Record<string, string>;
  set: (name: string, text: string | null) => void;
}

/** Text that someone wrote and did not send yet. Kept for this tab, so that a reload or a wrong click loses nothing. */
const useDrafts = create<Drafts>()(
  persist(
    (set) => ({
      texts: {},
      set: (name, text) => {
        set(({ texts }) => {
          const { [name]: _, ...others } = texts;
          return { texts: text ? { ...others, [name]: text } : others };
        });
      },
    }),
    {
      name: 'drafts',
      storage: createJSONStorage(() => sessionStorage),
      partialize: ({ texts }) => ({ texts }),
      // The server has no session storage. The first render in the browser must look like the one from there.
      skipHydration: true,
    },
  ),
);
if (typeof window !== 'undefined') void useDrafts.persist.rehydrate();

export function useDraft(name: string): [string, (text: string | null) => void, boolean] {
  const text = useDrafts((state) => state.texts[name]);
  const set = useDrafts((state) => state.set);
  return [
    text ?? '',
    (next) => {
      set(name, next);
    },
    text !== undefined,
  ];
}

/** What one person wrote is not for the next one at this computer. */
export const forgetDrafts = (): void => {
  useDrafts.setState({ texts: {} });
};
