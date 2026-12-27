const maxLength = 10;

/**
 * Keys to try for a project with this name, the best first: "Website relaunch" gives WR, WR2, WR3 and so on,
 * and "Website" gives WEB.
 */
export function* keysFor(name: string): Generator<string> {
  const words = name
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toUpperCase()
    .split(/[^A-Z0-9]+/)
    .filter(Boolean);
  const initials = words.map((word) => word.charAt(0)).join('');
  let base = words.length > 1 ? initials : (words[0] ?? '').slice(0, 3);
  // A key starts with a letter and has at least two characters. Names in other scripts leave nothing to use.
  base = base.replace(/^\d+/, '').slice(0, 5);
  if (base.length < 2) base = 'PRJ';
  yield base;
  for (let n = 2; ; n++) yield `${base}${n}`.slice(0, maxLength);
}
