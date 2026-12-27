/** A name people recognise in their list of devices. Order matters: Edge also says Chrome, Chrome says Safari. */
export function deviceName(userAgent: string | null): string {
  const find = (names: Record<string, RegExp>): string | undefined =>
    Object.entries(names).find(([, pattern]) => pattern.test(userAgent ?? ''))?.[0];
  const browser = find({
    Edge: /Edg\//,
    Opera: /OPR\//,
    Firefox: /Firefox\//,
    Chrome: /Chrome\//,
    Safari: /Safari\//,
  });
  const system = find({
    iPhone: /iPhone/,
    iPad: /iPad/,
    Android: /Android/,
    Windows: /Windows/,
    macOS: /Mac OS X/,
    Linux: /Linux/,
  });
  if (!browser && !system) return 'Unknown device';
  return `${browser ?? 'Browser'}${system ? ` on ${system}` : ''}`;
}
