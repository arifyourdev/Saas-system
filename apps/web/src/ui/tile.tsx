import { clsx } from 'clsx';

import { colorOf } from './color-of';

const sizes = {
  xs: 'size-5 rounded-sm text-[0.5625rem]',
  sm: 'size-6 rounded-sm text-[0.625rem]',
  md: 'size-9 rounded-md text-sm',
  lg: 'size-11 rounded-lg text-base',
};

/** The face of a project. Decoration, because its name always stands next to it. */
export function Tile({ id, text, size = 'sm' }: { id: string; text: string; size?: keyof typeof sizes }) {
  return (
    <span
      aria-hidden
      className={clsx(
        'inline-flex shrink-0 items-center justify-center bg-linear-to-br from-white/10 to-black/15 font-semibold tracking-tight text-white select-none',
        sizes[size],
        colorOf(id),
      )}
    >
      {text.slice(0, 2)}
    </span>
  );
}
