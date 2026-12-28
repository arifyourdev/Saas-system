/** Strong colors that white text is readable on, in light and dark. */
const colors = [
  'bg-[oklch(51%_0.17_262)]',
  'bg-[oklch(50%_0.1_200)]',
  'bg-[oklch(50%_0.12_150)]',
  'bg-[oklch(52%_0.115_65)]',
  'bg-[oklch(53%_0.16_35)]',
  'bg-[oklch(52%_0.18_5)]',
  'bg-[oklch(50%_0.18_325)]',
  'bg-[oklch(50%_0.18_295)]',
  'bg-[oklch(44%_0.08_230)]',
  'bg-[oklch(46%_0.1_125)]',
  'bg-[oklch(42%_0.05_265)]',
  'bg-[oklch(45%_0.1_45)]',
];

/** People and projects keep their color everywhere and forever, because their ID decides it. */
export function colorOf(id: string): string {
  return colors[Number.parseInt(id.slice(-4), 16) % colors.length] ?? '';
}
