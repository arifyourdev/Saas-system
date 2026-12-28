import { formatAgo, formatMoment } from '@/lib/format';

export function Ago({ at }: { at: string }) {
  return (
    <time dateTime={at} title={formatMoment(at)} className="whitespace-nowrap">
      {formatAgo(at)}
    </time>
  );
}
