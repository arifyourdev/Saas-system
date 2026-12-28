import { clsx } from 'clsx';
import { CircleAlert, CircleCheck, Info, TriangleAlert } from 'lucide-react';
import type { ReactNode } from 'react';

const tones = {
  info: { look: 'bg-brand-wash text-brand-ink', Icon: Info },
  good: { look: 'bg-good-wash text-good', Icon: CircleCheck },
  warn: { look: 'bg-warn-wash text-warn', Icon: TriangleAlert },
  bad: { look: 'bg-bad-wash text-bad', Icon: CircleAlert },
} as const;

interface NoticeProps {
  tone?: keyof typeof tones;
  /** Read out when it appears. For what follows from something the person just did. */
  announce?: boolean;
  /** A button or link that helps. */
  action?: ReactNode;
  children: ReactNode;
}

export function Notice({ tone = 'info', announce = false, action, children }: NoticeProps) {
  const { look, Icon } = tones[tone];
  return (
    <div
      role={announce ? (tone === 'bad' ? 'alert' : 'status') : undefined}
      className={clsx('flex flex-wrap items-center gap-x-3 gap-y-2 rounded-md px-3 py-2.5', look)}
    >
      <Icon aria-hidden className="size-4 shrink-0" />
      <div className="min-w-0 flex-1 basis-48 text-pretty">{children}</div>
      {action}
    </div>
  );
}
