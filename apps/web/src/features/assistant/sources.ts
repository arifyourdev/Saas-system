/** The parts of a Markdown tree that matter here. */
interface Node {
  type: string;
  value?: string;
  url?: string;
  children?: Node[];
}

const prefix = '#source-';

/** Turns `[2]` in a text into a link to the second source. Other numbers in brackets stay as they are. */
export function linkSources(count: number) {
  const inNode = (node: Node): void => {
    node.children = node.children?.flatMap((child) => {
      if (child.type === 'text') return split(child.value ?? '', count);
      // Not inside of a link, where another link cannot be.
      if (child.type !== 'link' && child.type !== 'linkReference') inNode(child);
      return [child];
    });
  };
  return inNode;
}

function split(text: string, count: number): Node[] {
  // Every second part is a number that was in brackets.
  return text.split(/\[(\d{1,3})\]/).flatMap((part, index): Node[] => {
    if (index % 2 === 0) return part === '' ? [] : [{ type: 'text', value: part }];
    const number = Number(part);
    return number >= 1 && number <= count
      ? [{ type: 'link', url: `${prefix}${number}`, children: [{ type: 'text', value: part }] }]
      : [{ type: 'text', value: `[${part}]` }];
  });
}

export function sourceNumber(href: string): number | null {
  const number = href.startsWith(prefix) ? Number(href.slice(prefix.length)) : Number.NaN;
  return Number.isInteger(number) ? number : null;
}
