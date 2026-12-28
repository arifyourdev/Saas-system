'use client';

import { clsx } from 'clsx';
import { SendHorizontal, Square } from 'lucide-react';
import type { KeyboardEvent, ReactNode } from 'react';

import { useDraft } from '@/lib/drafts';
import { Button } from '@/ui/button';
import { controlClass } from '@/ui/field';

interface ComposerProps {
  /** Tells unsent text of one conversation from that of others. */
  draftName: string;
  label: string;
  placeholder: string;
  pending: boolean;
  /** Something is being answered, and this ends it. */
  onStop?: (() => void) | null;
  stopping?: boolean;
  onSend: (text: string, clear: () => void) => void;
  autoFocus?: boolean;
  /** Next to the button, such as what the question is about. */
  children?: ReactNode;
}

/** Enter sends, as in every chat. Shift and Enter begins a new line. */
export function Composer({
  draftName,
  label,
  placeholder,
  pending,
  onStop = null,
  stopping = false,
  onSend,
  autoFocus,
  children,
}: ComposerProps) {
  const [text, setText] = useDraft(draftName);
  const send = () => {
    if (text.trim() === '' || pending || onStop) return;
    onSend(text.trim(), () => {
      setText(null);
    });
  };
  const onKeyDown = (event: KeyboardEvent) => {
    // While someone composes a character of another script, Enter only confirms it.
    if (event.key !== 'Enter' || event.shiftKey || event.nativeEvent.isComposing) return;
    event.preventDefault();
    send();
  };
  return (
    <form
      className="grid gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      <textarea
        aria-label={label}
        placeholder={placeholder}
        autoFocus={autoFocus}
        maxLength={20_000}
        rows={2}
        value={text}
        onChange={({ target }) => {
          setText(target.value);
        }}
        onKeyDown={onKeyDown}
        className={clsx(
          controlClass,
          'field-sizing-content max-h-60 min-h-16 resize-none py-2 leading-relaxed',
        )}
      />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <div className="flex min-w-0 flex-1 items-center gap-2 text-[0.8125rem] text-ink-soft">
          {children}
        </div>
        {onStop ? (
          <Button size="sm" pending={stopping} onClick={onStop}>
            {stopping ? null : <Square aria-hidden />}
            Stop
          </Button>
        ) : (
          <Button type="submit" size="sm" look="primary" pending={pending} disabled={text.trim() === ''}>
            {pending ? null : <SendHorizontal aria-hidden />}
            Ask
          </Button>
        )}
      </div>
    </form>
  );
}
