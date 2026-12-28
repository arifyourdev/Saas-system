'use client';

import { Menu as Base } from '@base-ui/react/menu';
import { clsx } from 'clsx';
import Link from 'next/link';
import type { ReactElement, ReactNode } from 'react';

export function Menu({
  trigger,
  children,
  align = 'end',
}: {
  trigger: ReactElement;
  children: ReactNode;
  align?: 'start' | 'end';
}) {
  return (
    <Base.Root>
      <Base.Trigger render={trigger} />
      <Base.Portal>
        <Base.Positioner align={align} sideOffset={4} className="z-50 outline-none">
          <Base.Popup className="max-h-(--available-height) min-w-48 overflow-y-auto rounded-lg border border-line bg-raised p-1 shadow-float outline-none">
            {children}
          </Base.Popup>
        </Base.Positioner>
      </Base.Portal>
    </Base.Root>
  );
}

const itemClass = (danger = false) =>
  clsx(
    'flex w-full cursor-default items-center gap-2.5 rounded-sm px-2 py-1.5 outline-none select-none data-disabled:opacity-50 data-highlighted:bg-hover pointer-coarse:py-2.5 [&_svg]:size-4 [&_svg]:shrink-0',
    danger ? 'text-bad' : 'text-ink [&_svg]:text-ink-soft',
  );

interface ItemProps {
  onClick: () => void;
  danger?: boolean;
  disabled?: boolean;
  children: ReactNode;
}

export function MenuItem({ onClick, danger, disabled, children }: ItemProps) {
  return (
    <Base.Item onClick={onClick} disabled={disabled} className={itemClass(danger)}>
      {children}
    </Base.Item>
  );
}

export function MenuLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Base.LinkItem render={<Link href={href} />} closeOnClick className={itemClass()}>
      {children}
    </Base.LinkItem>
  );
}

export function MenuGroup({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Base.Group className="border-line not-first:mt-1 not-first:border-t not-first:pt-1">
      <Base.GroupLabel className="px-2 pt-1 pb-0.5 text-xs text-ink-soft">{label}</Base.GroupLabel>
      {children}
    </Base.Group>
  );
}

export function MenuRadio<Value extends string>({
  label,
  value,
  onChange,
  options,
}: {
  label: string;
  value: Value;
  onChange: (value: Value) => void;
  options: { value: Value; label: string }[];
}) {
  return (
    <Base.RadioGroup
      value={value}
      onValueChange={(next) => {
        onChange(next);
      }}
      className="border-line not-first:mt-1 not-first:border-t not-first:pt-1"
    >
      <p className="px-2 pt-1 pb-0.5 text-xs text-ink-soft">{label}</p>
      {options.map((option) => (
        <Base.RadioItem key={option.value} value={option.value} closeOnClick className={itemClass()}>
          <span className="flex size-4 items-center justify-center">
            <Base.RadioItemIndicator className="size-2 rounded-full bg-brand-ink" />
          </span>
          {option.label}
        </Base.RadioItem>
      ))}
    </Base.RadioGroup>
  );
}
