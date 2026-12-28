import type { Person } from '@saas/contracts';
import { clsx } from 'clsx';
import { UserRound } from 'lucide-react';

/** Six quiet colors, each readable with its own dark or light text. The person decides which, so it never changes. */
const colors = [
  'bg-[light-dark(oklch(90%_0.05_255),oklch(38%_0.08_258))]',
  'bg-[light-dark(oklch(90%_0.05_160),oklch(38%_0.06_160))]',
  'bg-[light-dark(oklch(91%_0.06_80),oklch(39%_0.06_75))]',
  'bg-[light-dark(oklch(90%_0.05_20),oklch(39%_0.08_20))]',
  'bg-[light-dark(oklch(90%_0.05_310),oklch(39%_0.08_310))]',
  'bg-[light-dark(oklch(90%_0.05_205),oklch(38%_0.06_210))]',
];

const sizes = { sm: 'size-5.5 text-[0.625rem]', md: 'size-7 text-[0.6875rem]', lg: 'size-10 text-sm' };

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
    <span
      {...words}
      className={clsx(
        shape,
        'text-ink',
        colors[Number.parseInt(person.userId.slice(-4), 16) % colors.length],
      )}
    >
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
