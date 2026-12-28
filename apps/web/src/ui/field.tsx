'use client';

import { Field } from '@base-ui/react/field';
import { Switch as BaseSwitch } from '@base-ui/react/switch';
import { Checkbox as BaseCheckbox } from '@base-ui/react/checkbox';
import { clsx } from 'clsx';
import { Check, Eye, EyeOff } from 'lucide-react';
import { useState, type ComponentProps, type ReactNode } from 'react';

import { IconButton } from './button';

export const controlClass =
  'w-full rounded-md border border-line-strong bg-panel px-3 text-ink placeholder:text-ink-soft data-invalid:border-bad focus-visible:outline-offset-0 pointer-coarse:text-base';

export interface FieldProps {
  name: string;
  label: string;
  hint?: ReactNode;
  /** For fields whose meaning is clear from what is around them. */
  hideLabel?: boolean;
}

/** Label, help and error around any control, connected so that a screen reader reads them together. */
export function FieldFrame({ name, label, hint, hideLabel, children }: FieldProps & { children: ReactNode }) {
  return (
    <Field.Root name={name} className="grid content-start gap-1.5">
      <Field.Label className={hideLabel ? 'sr-only' : 'w-fit font-medium'}>{label}</Field.Label>
      {children}
      {hint ? <Field.Description className="text-[0.8125rem] text-ink-soft">{hint}</Field.Description> : null}
      <Field.Error className="text-[0.8125rem] font-medium text-bad" />
    </Field.Root>
  );
}

type TextFieldProps = FieldProps &
  Omit<ComponentProps<'input'>, 'name' | 'className' | 'defaultValue' | 'value'> & {
    defaultValue?: string;
    value?: string;
    onValueChange?: (value: string) => void;
  };

export function TextField({ name, label, hint, hideLabel, onValueChange, ...input }: TextFieldProps) {
  return (
    <FieldFrame name={name} label={label} hint={hint} hideLabel={hideLabel}>
      <Field.Control
        {...input}
        onValueChange={onValueChange}
        className={clsx(controlClass, 'h-9 pointer-coarse:h-11')}
      />
    </FieldFrame>
  );
}

/**
 * Not `type="email"`: the browser would judge the address first, with its own rules and its own words,
 * in the language of the browser. The keyboard and autofill of an email field stay.
 */
export function EmailField(props: Omit<TextFieldProps, 'type' | 'inputMode'>) {
  return <TextField {...props} inputMode="email" spellCheck={false} autoCapitalize="none" />;
}

export function PasswordField({ name, label, hint, ...input }: Omit<TextFieldProps, 'type'>) {
  const [visible, setVisible] = useState(false);
  return (
    <FieldFrame name={name} label={label} hint={hint}>
      <div className="relative">
        <Field.Control
          {...input}
          type={visible ? 'text' : 'password'}
          spellCheck={false}
          autoCapitalize="none"
          className={clsx(controlClass, 'h-9 pr-10 pointer-coarse:h-11')}
        />
        <div className="absolute inset-y-0 right-0.5 flex items-center">
          <IconButton
            type="button"
            label={visible ? 'Hide password' : 'Show password'}
            onClick={() => {
              setVisible(!visible);
            }}
          >
            {visible ? <EyeOff /> : <Eye />}
          </IconButton>
        </div>
      </div>
    </FieldFrame>
  );
}

type TextAreaFieldProps = FieldProps & {
  defaultValue?: string;
  value?: string;
  onValueChange?: (value: string) => void;
  rows?: number;
  placeholder?: string;
  autoFocus?: boolean;
  maxLength?: number;
  onKeyDown?: ComponentProps<'textarea'>['onKeyDown'];
};

export function TextAreaField({
  name,
  label,
  hint,
  hideLabel,
  rows = 4,
  onKeyDown,
  ...area
}: TextAreaFieldProps) {
  return (
    <FieldFrame name={name} label={label} hint={hint} hideLabel={hideLabel}>
      <Field.Control
        {...area}
        render={<textarea rows={rows} onKeyDown={onKeyDown} />}
        className={clsx(controlClass, 'field-sizing-content max-h-96 min-h-20 resize-y py-2 leading-relaxed')}
      />
    </FieldFrame>
  );
}

interface CheckFieldProps extends FieldProps {
  defaultChecked?: boolean;
  checked?: boolean;
  onCheckedChange?: (checked: boolean) => void;
  disabled?: boolean;
}

export function CheckField({ name, label, hint, hideLabel, ...box }: CheckFieldProps) {
  return (
    <Field.Root name={name} className="grid gap-0.5">
      <Field.Label className={clsx('flex w-fit items-start gap-2', box.disabled && 'opacity-60')}>
        <BaseCheckbox.Root
          {...box}
          className="mt-px flex size-4.5 shrink-0 items-center justify-center rounded-sm border border-line-strong bg-panel data-checked:border-brand data-checked:bg-brand"
        >
          <BaseCheckbox.Indicator className="text-white">
            <Check aria-hidden className="size-3.5" strokeWidth={3} />
          </BaseCheckbox.Indicator>
        </BaseCheckbox.Root>
        <span className={hideLabel ? 'sr-only' : ''}>{label}</span>
      </Field.Label>
      {hint ? (
        <Field.Description className="pl-6.5 text-[0.8125rem] text-ink-soft">{hint}</Field.Description>
      ) : null}
      <Field.Error className="pl-6.5 text-[0.8125rem] font-medium text-bad" />
    </Field.Root>
  );
}

/** For something that takes effect at once. In a form that is sent later, use a CheckField. */
export function Switch({ label, hint, hideLabel, name, ...box }: CheckFieldProps) {
  return (
    <Field.Root name={name} className="flex items-start justify-between gap-6">
      <div className={hideLabel ? 'sr-only' : 'grid gap-0.5'}>
        <Field.Label className="font-medium">{label}</Field.Label>
        {hint ? <Field.Description className="text-pretty text-ink-soft">{hint}</Field.Description> : null}
      </div>
      <BaseSwitch.Root
        {...box}
        className="flex h-6 w-10 shrink-0 items-center rounded-full bg-line-strong p-0.5 transition-colors data-checked:bg-brand data-disabled:opacity-50"
      >
        <BaseSwitch.Thumb className="size-5 rounded-full bg-white transition-transform data-checked:translate-x-4" />
      </BaseSwitch.Root>
    </Field.Root>
  );
}
