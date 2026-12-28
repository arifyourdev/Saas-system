import type { Person } from '@saas/contracts';
import { clsx } from 'clsx';
import { UserRound } from 'lucide-react';

import { colorOf } from './color-of';

const sizes = { sm: 'size-6 text-[0.625rem]', md: 'size-8 text-xs', lg: 'size-10 text-sm' };

/** Decoration next to a name, or with `alone` the name itself. */
export function Avatar({
  person,
  size = 'sm',
  alone = false,
}: {
  person: Person | null;
  size?: keyof typeof sizes;
  alone?: boolean;
}) {
  const shape = clsx(
    'inline-flex shrink-0 items-center justify-center rounded-full font-semibold select-none',
    sizes[size],
  );
  const name = person?.displayName ?? 'Nobody';
  const words = alone ? { role: 'img', 'aria-label': name, title: name } : { 'aria-hidden': true };
  if (!person) {
    return (
      <span {...words} className={clsx(shape, 'border border-dashed border-line-strong text-ink-soft')}>
        <UserRound className="size-3" />
      </span>
    );
  }
  return (
    <span {...words} className={clsx(shape, 'text-white', colorOf(person.userId))}>
      {initials(name)}
    </span>
  );
}

/** What a reader sees as one character, which can be several for a computer. */
const letters = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const firstLetter = (word: string): string =>
  letters.segment(word)[Symbol.iterator]().next().value?.segment ?? '';

export function initials(name: string): string {
  const words = name.trim().split(/\s+/);
  const found = [words[0], words.length > 1 ? words.at(-1) : undefined].map((word) =>
    firstLetter(word ?? ''),
  );
  return found.join('').toUpperCase();
}

export function PersonName({ person, nobody = 'Nobody' }: { person: Person | null; nobody?: string }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      <Avatar person={person} />
      <span className={clsx('truncate', !person && 'text-ink-soft')}>{person?.displayName ?? nobody}</span>
    </span>
  );
}
