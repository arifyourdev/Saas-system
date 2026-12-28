'use client';

import { Form as BaseForm } from '@base-ui/react/form';
import { clsx } from 'clsx';
import { useState, type ReactNode } from 'react';
import type { z } from 'zod';

import { ApiError, describeError } from '@/api/problem';
import { explain } from '@/lib/explain';
import { Button, type Look } from './button';
import { Notice } from './notice';

export type FormValues = Record<string, unknown>;

interface FormProps<Schema extends z.ZodType> {
  /** The same rules that the API uses. Here they answer without a round trip; there they decide. */
  schema: Schema;
  submit: (value: z.output<Schema>) => Promise<unknown>;
  /** Turns what the fields hold into what the schema expects. */
  prepare?: (values: FormValues) => unknown;
  submitLabel: string;
  submitLook?: Look['look'];
  /** Next to the button that sends the form. */
  actions?: ReactNode;
  /** Better words for some failures than those of the API. */
  describe?: (error: unknown) => ReactNode;
  className?: string;
  children?: ReactNode;
}

/** Checks, sends, and puts what went wrong next to the field it is about. */
export function Form<Schema extends z.ZodType>({
  schema,
  submit,
  prepare = (values) => values,
  submitLabel,
  submitLook = 'primary',
  actions,
  describe,
  className,
  children,
}: FormProps<Schema>) {
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<ReactNode>(null);
  const [pending, setPending] = useState(false);

  /** Shows what belongs to a field there, and the rest above the button. */
  const show = (problems: { path: string; message: string }[], fields: string[]): boolean => {
    const placed = problems.filter(({ path }) => fields.includes(path));
    const rest = problems.filter(({ path }) => !fields.includes(path));
    setErrors(Object.fromEntries(placed.map(({ path, message }) => [path, message])));
    setFailure(rest[0]?.message ?? null);
    return problems.length > 0;
  };

  const send = async (values: FormValues) => {
    const fields = Object.keys(values);
    const checked = schema.safeParse(prepare(values), { error: explain });
    const issues = checked.error?.issues ?? [];
    if (
      show(
        issues.map(({ path, message }) => ({ path: path.join('.'), message })),
        fields,
      )
    )
      return;
    setPending(true);
    try {
      await submit(checked.data as z.output<Schema>);
    } catch (error) {
      const problems = error instanceof ApiError ? (error.problem.errors ?? []) : [];
      if (!show(problems, fields)) setFailure(describe?.(error) ?? describeError(error));
    } finally {
      setPending(false);
    }
  };

  return (
    <BaseForm
      errors={errors}
      onFormSubmit={(values: FormValues) => {
        if (!pending) void send(values);
      }}
      className={clsx('grid gap-4', className)}
    >
      {children}
      {failure ? (
        <Notice tone="bad" announce>
          {failure}
        </Notice>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" look={submitLook} pending={pending}>
          {submitLabel}
        </Button>
        {actions}
      </div>
    </BaseForm>
  );
}

/** An empty field means "none", not an empty text. */
export const orNull = (value: unknown): unknown => (value === '' || value === undefined ? null : value);
export const orLeftOut = (value: unknown): unknown => (value === '' ? undefined : value);
export const asNumber = (value: unknown): unknown =>
  value === '' || value === undefined || value === null ? null : Number(value);
