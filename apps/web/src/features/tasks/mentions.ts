import type { Person } from '@saas/contracts';

/** What someone is typing after an @, right before the cursor. Null if they are not naming anyone. */
export function mentionAt(text: string, cursor: number): { start: number; query: string } | null {
  const match = /(?:^|[\s(])@([\p{L}\p{M}\p{N}.'’-]*(?: [\p{L}\p{M}\p{N}.'’-]+)?)$/u.exec(
    text.slice(0, cursor),
  );
  if (match?.[1] === undefined) return null;
  return { start: cursor - match[1].length - 1, query: match[1] };
}

export function insertMention(text: string, cursor: number, start: number, person: Person): [string, number] {
  const name = `@${person.displayName} `;
  return [text.slice(0, start) + name + text.slice(cursor).replace(/^ /, ''), start + name.length];
}

/** Only those who are still named when the comment is sent. */
export const stillMentioned = (text: string, chosen: Person[]): string[] => [
  ...new Set(
    chosen.filter(({ displayName }) => text.includes(`@${displayName}`)).map(({ userId }) => userId),
  ),
];
