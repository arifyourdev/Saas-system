import type { AiSource } from '@saas/contracts';
import Link from 'next/link';
import { useMemo } from 'react';
import ReactMarkdown, { type Components } from 'react-markdown';
import remarkGfm from 'remark-gfm';

import { headingsOf } from './headings';
import { linkSources, sourceNumber } from './sources';

interface AnswerProps {
  text: string;
  sources?: AiSource[];
  /** Where a source can be read. */
  pathOf: (source: AiSource) => string;
}

/**
 * Words of the model. Their links are shown and lead nowhere: a text that the model read can have talked it into
 * writing one, and an address can carry away what the answer is about.
 */
export default function AnswerText({ text, sources = [], pathOf }: AnswerProps) {
  const components = useMemo<Components>(
    () => ({
      a: ({ href = '', children }) => {
        const number = sourceNumber(href);
        const source = number === null ? undefined : sources[number - 1];
        if (source) {
          return (
            <Link
              href={pathOf(source)}
              data-source
              aria-label={`Source ${number}: ${source.title}`}
              title={source.title}
              className="mx-0.5 inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-sm bg-brand-wash px-1 align-text-top text-[0.6875rem] font-semibold text-brand-ink tabular-nums hover:underline"
            >
              {number}
            </Link>
          );
        }
        return children === href ? (
          href
        ) : (
          <>
            {children} ({href})
          </>
        );
      },
      img: ({ alt }) => alt ?? null,
      // A column without a name has no header.
      th: ({ children }) => (children ? <th scope="col">{children}</th> : <td />),
      ...headingsOf(text),
    }),
    [text, sources, pathOf],
  );
  return (
    <div className="prose">
      <ReactMarkdown remarkPlugins={[remarkGfm, [linkSources, sources.length]]} components={components}>
        {text}
      </ReactMarkdown>
    </div>
  );
}
