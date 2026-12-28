'use client';

import { Field } from '@base-ui/react/field';
import { Select } from '@base-ui/react/select';
import { clsx } from 'clsx';
import { Check, ChevronDown, Search } from 'lucide-react';
import type { ReactNode } from 'react';

import { controlClass, FieldFrame, type FieldProps } from './field';

export interface Option {
  value: string;
  label: string;
  /** In front of the label, such as a color or a picture. */
  mark?: ReactNode;
  hint?: string;
  disabled?: boolean;
}

interface Shared {
  /** What it chooses. Read out, and shown only by PickerField. */
  label: string;
  /** A label on the screen names it already. */
  labelled?: boolean;
  options: Option[];
  /** Shown while nothing is chosen. */
  placeholder?: string;
  /** Adds a field to type in. For lists too long to look through. */
  searchable?: boolean;
  /** Lets the server do the searching, for lists too long to have here. */
  search?: { value: string; onChange: (value: string) => void; pending: boolean };
  disabled?: boolean;
  /** `plain` for places full of values, where a border around each would be too much. */
  look?: 'field' | 'plain' | 'filter' | 'status';
  /** For filters: something is chosen, so it narrows what is shown. */
  active?: boolean;
  /** More classes for the button. */
  className?: string;
  /** Shown in place of the chosen label. */
  children?: ReactNode;
}
type One = Shared & {
  multiple?: false;
  value: string | null;
  onChange: (value: string) => void;
  name?: string;
};
type Many = Shared & { multiple: true; value: string[]; onChange: (value: string[]) => void; name?: string };

const looks = {
  field: clsx(controlClass, 'h-9 pointer-coarse:h-11'),
  plain:
    'min-h-8 w-full rounded-md px-2 py-1 hover:bg-hover data-disabled:hover:bg-transparent pointer-coarse:min-h-10',
  filter: 'h-8 rounded-md border px-2.5 font-medium pointer-coarse:h-10',
  status: 'h-8 w-fit rounded-md px-3 font-semibold pointer-coarse:h-10',
};

/** Chooses from a list: one or several, with or without a field to search in. */
export function Picker(props: One | Many) {
  const {
    label,
    labelled = false,
    options,
    placeholder = 'Choose',
    searchable,
    search,
    disabled,
    look = 'field',
    active = false,
    className,
    children,
  } = props;
  const chosen = options.filter(({ value }) =>
    props.multiple ? props.value.includes(value) : props.value === value,
  );
  const root = (
    <Select.Root<string, boolean>
      name={props.name}
      items={options}
      multiple={props.multiple ?? false}
      disabled={disabled}
      value={props.value}
      onValueChange={(value) => {
        if (props.multiple) props.onChange(value as string[]);
        else if (typeof value === 'string') props.onChange(value);
      }}
    >
      <Select.Trigger
        aria-label={labelled ? undefined : label}
        className={clsx(
          'flex min-w-0 items-center justify-between gap-2 text-left transition-colors duration-100 select-none',
          looks[look],
          look === 'filter' &&
            (active
              ? 'border-brand-ink/60 bg-brand-wash text-brand-ink'
              : 'border-line-strong/45 bg-panel text-ink hover:bg-hover'),
          className,
        )}
      >
        <span className="flex min-w-0 items-center gap-2">
          {children ?? (
            <>
              {chosen.length === 1 ? chosen[0]?.mark : null}
              <span className={clsx('truncate', chosen.length === 0 && 'text-ink-soft')}>
                {chosen.length === 0
                  ? placeholder
                  : chosen.length === 1
                    ? chosen[0]?.label
                    : `${chosen.length} chosen`}
              </span>
            </>
          )}
        </span>
        {look === 'plain' ? null : (
          <ChevronDown
            aria-hidden
            className={clsx('size-4 shrink-0', look === 'field' ? 'text-ink-soft' : 'opacity-70')}
          />
        )}
      </Select.Trigger>
      <Select.Portal>
        <Select.Positioner
          sideOffset={4}
          align="start"
          alignItemWithTrigger={false}
          className="z-50 max-w-(--available-width) outline-none"
        >
          <Select.Popup className="max-h-[min(22rem,var(--available-height))] min-w-[max(var(--anchor-width),12rem)] overflow-y-auto rounded-lg border border-line bg-raised p-1 shadow-float outline-none">
            {searchable || search ? (
              <div className="sticky -top-1 z-10 -mx-1 -mt-1 mb-1 flex items-center gap-2 border-b border-line bg-raised px-3">
                <Search aria-hidden className="size-4 shrink-0 text-ink-soft" />
                <Select.Input
                  aria-label={`Search: ${label}`}
                  placeholder="Search"
                  className="h-9 w-full bg-transparent outline-none placeholder:text-ink-soft pointer-coarse:h-11 pointer-coarse:text-base"
                />
              </div>
            ) : null}
            {searchable || search ? (
              <Select.Empty>
                <p className="px-2 py-1.5 text-ink-soft">
                  {search?.pending ? 'Searching…' : 'Nothing found'}
                </p>
              </Select.Empty>
            ) : null}
            <Select.List aria-label={label}>
              {options.map((option) => (
                <Select.Item
                  key={option.value}
                  value={option.value}
                  label={option.label}
                  disabled={option.disabled}
                  className="flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 outline-none select-none data-disabled:opacity-50 data-highlighted:bg-hover pointer-coarse:py-2.5"
                >
                  {option.mark}
                  <span className="min-w-0 flex-1">
                    <Select.ItemText className="block truncate">{option.label}</Select.ItemText>
                    {option.hint ? (
                      <span className="block truncate text-xs text-ink-soft">{option.hint}</span>
                    ) : null}
                  </span>
                  <Select.ItemIndicator>
                    <Check aria-hidden className="size-4 text-brand-ink" />
                  </Select.ItemIndicator>
                </Select.Item>
              ))}
            </Select.List>
          </Select.Popup>
        </Select.Positioner>
      </Select.Portal>
    </Select.Root>
  );
  if (search) {
    return (
      <Select.FilterProvider filter={null} value={search.value} onValueChange={search.onChange} autoHighlight>
        {root}
      </Select.FilterProvider>
    );
  }
  return searchable ? <Select.FilterProvider autoHighlight>{root}</Select.FilterProvider> : root;
}

type PickerFieldProps = Omit<FieldProps, 'hideLabel'> &
  Omit<Shared, 'labelled' | 'look' | 'children'> & {
    value: string | null;
    onChange: (value: string) => void;
  };

export function PickerField({ name, label, hint, ...picker }: PickerFieldProps) {
  return (
    <Field.Root name={name} className="grid content-start gap-1.5">
      <Field.Label nativeLabel={false} render={<div />} className="w-fit font-medium">
        {label}
      </Field.Label>
      <Picker {...picker} label={label} labelled name={name} />
      {hint ? <Field.Description className="text-[0.8125rem] text-ink-soft">{hint}</Field.Description> : null}
      <Field.Error className="text-[0.8125rem] font-medium text-bad" />
    </Field.Root>
  );
}

export { FieldFrame };
