import { Meter as Base } from '@base-ui/react/meter';
import { clsx } from 'clsx';
import { CircleAlert, TriangleAlert } from 'lucide-react';

/** How much of a whole is done. The numbers stand next to it in words. */
export function ProgressBar({ value, max, label }: { value: number; max: number; label: string }) {
  return (
    <Base.Root aria-label={label} value={value} max={Math.max(max, 1)}>
      <Base.Track className="h-1.5 overflow-hidden rounded-full bg-brand-ink/18">
        <Base.Indicator className="rounded-r-full bg-brand-ink" />
      </Base.Track>
    </Base.Root>
  );
}

interface MeterProps {
  label: string;
  value: number;
  /** Null means that there is no limit. */
  max: number | null;
  format: (value: number) => string;
}

/** How much of a limit is used. The color says how close it is, and so do an icon and words. */
export function Meter({ label, value, max, format }: MeterProps) {
  const share = max === null ? 0 : max === 0 ? 1 : value / max;
  const state = max === null ? 'free' : share >= 1 ? 'full' : share >= 0.8 ? 'close' : 'fine';
  return (
    <Base.Root
      value={Math.min(value, max ?? value)}
      max={Math.max(max ?? value, 1)}
      getAriaValueText={() =>
        max === null ? `${format(value)}, no limit` : `${format(value)} of ${format(max)}`
      }
      className="grid gap-x-6 gap-y-1.5 sm:grid-cols-[9rem_minmax(0,1fr)_14rem] sm:items-center"
    >
      <Base.Label className="font-medium">{label}</Base.Label>
      <Base.Track
        className={clsx(
          'h-2 overflow-hidden rounded-full',
          state === 'full' ? 'bg-bad/18' : state === 'close' ? 'bg-warn/20' : 'bg-brand-ink/18',
        )}
      >
        <Base.Indicator
          className={clsx(
            'rounded-r-full',
            state === 'full'
              ? 'bg-bad'
              : state === 'close'
                ? 'bg-warn'
                : state === 'free'
                  ? 'bg-transparent'
                  : 'bg-brand-ink',
          )}
        />
      </Base.Track>
      <span className="flex items-center gap-2 text-ink-soft">
        {max === null ? `${format(value)}, no limit` : `${format(value)} of ${format(max)}`}
        {state === 'full' ? (
          <span className="inline-flex items-center gap-1 font-medium text-bad">
            <CircleAlert aria-hidden className="size-3.5" />
            Full
          </span>
        ) : state === 'close' ? (
          <span className="inline-flex items-center gap-1 font-medium text-warn">
            <TriangleAlert aria-hidden className="size-3.5" />
            Nearly full
          </span>
        ) : null}
      </span>
    </Base.Root>
  );
}
