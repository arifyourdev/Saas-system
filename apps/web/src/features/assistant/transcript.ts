/** What can be read in the browser as it is. Other files belong to a task, where the assistant finds them too. */
export const transcriptTypes = ['.txt', '.md', '.vtt', '.srt'];

const timing = /^(\d{1,2}:)?\d{1,2}:\d{2}[.,]\d{3}\s+-->/;

/**
 * The words of a transcript. Subtitle files have a time before every few words, which the assistant does not need and
 * the organization would pay for.
 */
export function readTranscript(fileName: string, content: string): string {
  const lines = content.replace(/^\uFEFF/, '').split(/\r\n|\r|\n/);
  if (!/\.(vtt|srt)$/i.test(fileName)) return lines.join('\n').trim();
  const spoken: { speaker: string; words: string }[] = [];
  let inNote = false;
  lines.forEach((line, index) => {
    const text = line.trim();
    if (text === '') inNote = false;
    if (/^(WEBVTT|NOTE|STYLE|REGION)\b/.test(text)) inNote = true;
    // A number or name on its own line before a time is only a count.
    if (inNote || text === '' || timing.test(text) || timing.test(lines[index + 1]?.trim() ?? '')) return;
    const speaker = /<v(?:\.[^\s>]*)?\s+([^>]+)>/.exec(text)?.[1]?.trim() ?? '';
    const words = text.replaceAll(/<[^>]*>/g, '').trim();
    const last = spoken.at(-1);
    if (last && (last.speaker === speaker || speaker === '')) last.words += ` ${words}`;
    else spoken.push({ speaker, words });
  });
  return spoken.map(({ speaker, words }) => (speaker ? `${speaker}: ${words}` : words)).join('\n');
}
