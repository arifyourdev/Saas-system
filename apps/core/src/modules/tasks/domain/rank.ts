const digits = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
const base = digits.length;
const width = 6;
const half = digits.charAt(base / 2);

/**
 * A position between two others, as text that sorts bytewise. Null means there is nothing on that side. Moving
 * a card then changes that card alone, however long the column is.
 */
export function rankBetween(above: string | null, below: string | null): string {
  if (above !== null && below !== null) {
    if (above >= below) throw new Error('These positions are not in order');
    return middle(above, below);
  }
  if (above !== null) return step(above, 1) ?? above + half;
  if (below !== null) return step(below, -1) ?? middle('', below);
  return half + '0'.repeat(width - 2) + '1';
}

/**
 * Counts up or down at one end of a column. The text keeps its length, where halving the space would add a
 * character every few cards. Never ends in 0, because nothing fits between "A" and "A0".
 */
function step(rank: string, by: 1 | -1): string | null {
  let value = 0;
  for (const digit of rank.slice(0, width).padEnd(width, '0')) value = value * base + digits.indexOf(digit);
  do value += by;
  while (value % base === 0);
  if (value <= 0 || value >= base ** width) return null;
  let text = '';
  for (; value > 0; value = Math.floor(value / base)) text = `${digits[value % base]}${text}`;
  return text.padStart(width, '0');
}

/** Reads both as fractions, such as 0.A3, and returns a short one between them. An empty `above` is zero. */
function middle(above: string, below: string | null): string {
  if (below !== null) {
    let shared = 0;
    while (shared < below.length && (above[shared] ?? '0') === below[shared]) shared++;
    if (shared === below.length) throw new Error('There is no room between these positions');
    if (shared > 0) return below.slice(0, shared) + middle(above.slice(shared), below.slice(shared));
  }
  const low = above ? digits.indexOf(above.charAt(0)) : 0;
  const high = below === null ? base : digits.indexOf(below.charAt(0));
  if (high - low > 1) return digits.charAt(Math.round((low + high) / 2));
  if (below !== null && below.length > 1) return below.charAt(0);
  return digits.charAt(low) + middle(above.slice(1), null);
}
