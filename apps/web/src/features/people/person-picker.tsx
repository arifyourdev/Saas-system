'use client';

import type { Person } from '@saas/contracts';
import { useState } from 'react';

import { Avatar } from '@/ui/avatar';
import { Picker, type Option } from '@/ui/picker';
import { useOrg } from '../org/org-context';
import { usePeople } from './people';

interface PersonPickerProps {
  label: string;
  value: Person | null;
  onChange: (person: Person | null) => void;
  /** Shown while nobody is chosen, and in the list as the way to choose nobody. */
  nobody?: string;
  /** Leaves them out of the list. */
  without?: string[];
  look?: 'field' | 'plain' | 'filter';
  disabled?: boolean;
  /** Choosing nobody makes no sense here. */
  required?: boolean;
}

const none = 'none';

export function PersonPicker({
  label,
  value,
  onChange,
  nobody = 'Nobody',
  without = [],
  look = 'field',
  disabled,
  required = false,
}: PersonPickerProps) {
  const { me } = useOrg();
  const [text, setText] = useState('');
  // Nothing is read until someone opens a list, because a page can have dozens of these.
  const [touched, setTouched] = useState(false);
  const { people, pending } = usePeople(text, touched);

  const known = new Map<string, Person>();
  if (value) known.set(value.userId, value);
  if (text === '') known.set(me.userId, me);
  for (const { userId, displayName } of people) known.set(userId, { userId, displayName });
  const persons = [...known.values()].filter(({ userId }) => !without.includes(userId));
  const options: Option[] = [
    ...(required || text !== '' ? [] : [{ value: none, label: nobody, mark: <Avatar person={null} /> }]),
    ...persons.map((person) => ({
      value: person.userId,
      label: person.displayName,
      mark: <Avatar person={person} />,
      hint: person.userId === me.userId ? 'You' : undefined,
    })),
  ];
  return (
    // Focus comes before opening, with the mouse and with the keyboard.
    <div
      className="min-w-0"
      onFocus={() => {
        setTouched(true);
      }}
    >
      <Picker
        label={label}
        look={look}
        disabled={disabled}
        options={options}
        placeholder={nobody}
        value={value?.userId ?? (required ? null : none)}
        search={{ value: text, onChange: setText, pending }}
        onChange={(userId) => {
          onChange(known.get(userId) ?? null);
        }}
      >
        <span className="flex min-w-0 items-center gap-2">
          {look === 'filter' && !value ? null : <Avatar person={value} />}
          <span className={value ? 'truncate' : 'truncate text-ink-soft'}>
            {value?.displayName ?? nobody}
          </span>
        </span>
      </Picker>
    </div>
  );
}
