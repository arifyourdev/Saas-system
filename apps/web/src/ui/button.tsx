import { Button as BaseButton } from '@base-ui/react/button';
import { clsx } from 'clsx';
import Link from 'next/link';
import type { ComponentProps, ReactNode } from 'react';

import { Spinner } from './spinner';
import { Tooltip } from './tooltip';

const looks = {
  primary: 'bg-brand text-white shadow-card hover:bg-brand-strong',
  secondary: 'border border-line-strong/45 bg-panel text-ink hover:border-line-strong/70 hover:bg-hover',
  quiet: 'text-ink-soft hover:bg-hover hover:text-ink',
  danger: 'border border-bad/50 bg-panel text-bad hover:bg-bad-wash',
} as const;
const sizes = {
  md: 'h-9 px-3.5 pointer-coarse:h-11',
  sm: 'h-8 px-2.5 pointer-coarse:h-10',
  icon: 'size-8 pointer-coarse:size-10',
} as const;

export interface Look {
  look?: keyof typeof looks;
  size?: keyof typeof sizes;
}
export const buttonClass = ({ look = 'secondary', size = 'md' }: Look, more?: string): string =>
  clsx(
    'inline-flex shrink-0 items-center justify-center gap-1.5 rounded-md font-medium whitespace-nowrap transition-colors duration-100 select-none data-disabled:cursor-default data-disabled:opacity-55 [&_svg]:size-4 [&_svg]:shrink-0',
    looks[look],
    sizes[size],
    more,
  );

interface ButtonProps extends Omit<ComponentProps<typeof BaseButton>, 'className'>, Look {
  /** Work is under way. The button keeps its place and its focus, but does nothing. */
  pending?: boolean;
  className?: string;
}

export function Button({
  look,
  size,
  pending = false,
  disabled,
  className,
  children,
  ...props
}: ButtonProps) {
  return (
    <BaseButton
      {...props}
      disabled={disabled === true || pending}
      focusableWhenDisabled={pending}
      aria-busy={pending || undefined}
      className={buttonClass({ look, size }, className)}
    >
      {pending ? <Spinner /> : null}
      {children}
    </BaseButton>
  );
}

interface IconButtonProps extends Omit<ButtonProps, 'children' | 'aria-label'> {
  /** What it does. Shown on hover, and read out. */
  label: string;
  children: ReactNode;
}

export function IconButton({ label, children, look = 'quiet', size = 'icon', ...props }: IconButtonProps) {
  return (
    <Tooltip text={label}>
      <Button {...props} look={look} size={size} aria-label={label}>
        {children}
      </Button>
    </Tooltip>
  );
}

export function ButtonLink({
  look,
  size,
  className,
  ...props
}: Omit<ComponentProps<typeof Link>, 'className'> & Look & { className?: string }) {
  return <Link {...props} className={buttonClass({ look, size }, className)} />;
}
