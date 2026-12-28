/**
 * A name typed by a stranger, made safe for an email that we send. Line breaks could add paragraphs of their
 * own, and mail programs turn anything like a web address into a link, so its dots become look-alikes.
 */
export const plainName = (name: string): string =>
  name
    .replace(/[\s\p{Control}]+/gu, ' ')
    .replace(/\.(?=\S)/g, '\u2024')
    .replaceAll('://', ' ');
