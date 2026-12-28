const levels = [1, 2, 3, 4, 5, 6] as const;
type Heading = `h${(typeof levels)[number]}`;

/**
 * Which element each heading of an answer becomes. The highest one follows the title of the page, whichever level the
 * model began with, because someone who listens to the page goes from heading to heading.
 */
export function headingsOf(text: string): Record<Heading, Heading> {
  const used = [...text.matchAll(/^ {0,3}(#{1,6})(?=\s)/gm)].map(([, marks = '']) => marks.length);
  const highest = Math.min(6, ...used);
  return Object.fromEntries(
    levels.map((level) => [`h${level}`, `h${Math.min(Math.max(level - highest, 0) + 2, 6)}`]),
  ) as Record<Heading, Heading>;
}
