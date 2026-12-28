'use client';

import type { Person } from '@saas/contracts';
import { clsx } from 'clsx';
import { useId, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';

import { Avatar } from '@/ui/avatar';
import { Button } from '@/ui/button';
import { controlClass } from '@/ui/field';
import { usePeople } from '../people/people';
import { insertMention, mentionAt, stillMentioned } from './mentions';

interface CommentFormProps {
  label: string;
  text: string;
  onText: (text: string | null) => void;
  /** People who were named before, when changing a comment. */
  mentioned?: Person[];
  submitLabel: string;
  pending: boolean;
  onSubmit: (body: string, mentionedUserIds: string[]) => void;
  autoFocus?: boolean;
  actions?: ReactNode;
}

/** A field for Markdown that helps to name people: after an @ it offers them, and arrows, Enter and the mouse choose. */
export function CommentForm({
  label,
  text,
  onText,
  mentioned = [],
  submitLabel,
  pending,
  onSubmit,
  autoFocus,
  actions,
}: CommentFormProps) {
  const id = useId();
  const area = useRef<HTMLTextAreaElement>(null);
  const [cursor, setCursor] = useState(0);
  const [dismissed, setDismissed] = useState<number | null>(null);
  const [active, setActive] = useState(0);
  const [chosen, setChosen] = useState<Person[]>(mentioned);

  const naming = mentionAt(text, cursor);
  const query = naming && naming.start !== dismissed ? naming.query : null;
  const { people } = usePeople(query ?? '', query !== null);
  const offered = query === null ? [] : people.slice(0, 6);
  const current = Math.min(active, offered.length - 1);

  const choose = (person: Person) => {
    if (!naming) return;
    const [next, place] = insertMention(text, cursor, naming.start, person);
    onText(next);
    setChosen((all) => [...all, { userId: person.userId, displayName: person.displayName }]);
    setCursor(place);
    setActive(0);
    requestAnimationFrame(() => {
      area.current?.focus();
      area.current?.setSelectionRange(place, place);
    });
  };
  const send = () => {
    const body = text.trim();
    if (body && !pending) onSubmit(body, stillMentioned(body, chosen));
  };
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      send();
      return;
    }
    const person = offered[current];
    if (!person) return;
    if (event.key === 'ArrowDown') setActive((current + 1) % offered.length);
    else if (event.key === 'ArrowUp') setActive((current - 1 + offered.length) % offered.length);
    else if (event.key === 'Enter' || event.key === 'Tab') choose(person);
    else if (event.key === 'Escape') {
      event.stopPropagation();
      setDismissed(naming?.start ?? null);
    } else return;
    event.preventDefault();
  };

  return (
    <div className="grid gap-2">
      <div className="relative">
        <textarea
          ref={area}
          aria-label={label}
          aria-autocomplete="list"
          aria-controls={offered.length > 0 ? id : undefined}
          aria-activedescendant={offered.length > 0 ? `${id}-${current}` : undefined}
          placeholder="Write a comment. @ names someone."
          autoFocus={autoFocus}
          maxLength={20_000}
          rows={3}
          className={clsx(
            controlClass,
            'field-sizing-content max-h-80 min-h-20 resize-y py-2 leading-relaxed',
          )}
          value={text}
          onChange={({ target }) => {
            onText(target.value);
            setCursor(target.selectionStart);
            setActive(0);
          }}
          onSelect={({ currentTarget }) => {
            setCursor(currentTarget.selectionStart);
          }}
          onBlur={() => {
            setDismissed(naming?.start ?? null);
          }}
          onKeyDown={onKeyDown}
        />
        {offered.length > 0 ? (
          <ul
            id={id}
            role="listbox"
            aria-label="People"
            className="absolute top-full left-0 z-20 mt-1 w-64 rounded-lg border border-line bg-raised p-1 shadow-float"
          >
            {offered.map((person, index) => (
              <li
                key={person.userId}
                id={`${id}-${index}`}
                role="option"
                aria-selected={index === current}
                className={clsx(
                  'flex items-center gap-2 rounded-sm px-2 py-1.5',
                  index === current && 'bg-hover',
                )}
                // Before the field loses its focus.
                onPointerDown={(event) => {
                  event.preventDefault();
                  choose(person);
                }}
              >
                <Avatar person={person} />
                <span className="truncate">{person.displayName}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      <div className="flex gap-2">
        <Button size="sm" look="primary" pending={pending} disabled={text.trim() === ''} onClick={send}>
          {submitLabel}
        </Button>
        {actions}
      </div>
    </div>
  );
}
