import { CalendarDays } from 'lucide-react';

import { Avatar } from '@/ui/avatar';
import { PriorityIcon, StatusIcon } from '../tasks/bits';

const ann = { userId: '0003', displayName: 'Ann Kowalski' };
const ben = { userId: '0005', displayName: 'Ben Okafor' };
const chloe = { userId: '0002', displayName: 'Chloé Dubois' };

const columns = [
  {
    name: 'To do',
    category: 'todo',
    cards: [
      {
        key: 'WEB-5',
        title: 'Redirects from the old addresses',
        priority: 'high',
        due: '6 Jan',
        person: ben,
      },
      {
        key: 'WEB-7',
        title: 'Check contrast and keyboard use on every page',
        priority: 'medium',
        due: null,
        person: ann,
      },
    ],
  },
  {
    name: 'In progress',
    category: 'in_progress',
    cards: [
      {
        key: 'WEB-1',
        title: 'Move the case studies to the new layout',
        priority: 'high',
        due: '31 Dec',
        person: ann,
      },
      {
        key: 'WEB-2',
        title: 'Write the copy for the pricing page',
        priority: 'medium',
        due: '29 Dec',
        person: chloe,
      },
      {
        key: 'WEB-8',
        title: 'Contact form sends to the wrong inbox',
        priority: 'low',
        due: null,
        person: ben,
      },
    ],
  },
  {
    name: 'Done',
    category: 'done',
    cards: [
      { key: 'WEB-14', title: 'Set up the staging site', priority: 'high', due: null, person: ben },
      { key: 'WEB-12', title: 'Choose the hosting region', priority: 'medium', due: null, person: chloe },
    ],
  },
] as const;

/** The board as it looks in the product, with example tasks. A drawing, so nothing in it can be used. */
export function BoardPicture() {
  return (
    <div
      role="img"
      aria-label="A board with the columns To do, In progress and Done. Each card shows a task, who has it and when it is due."
      className="overflow-hidden rounded-lg border border-line bg-panel shadow-float select-none"
    >
      <div aria-hidden className="grid grid-cols-[repeat(3,minmax(13rem,1fr))] gap-3 p-3 sm:p-4">
        {columns.map(({ name, category, cards }) => (
          <div key={name} className="grid content-start gap-2 rounded-lg bg-sunken p-2">
            <p className="flex items-center gap-2 px-1.5 py-1 font-medium">
              <StatusIcon category={category} />
              {name}
              <span className="font-normal text-ink-soft">{cards.length}</span>
            </p>
            {cards.map(({ key, title, priority, due, person }) => (
              <div key={key} className="grid gap-3 rounded-md border border-line bg-panel p-3">
                <p className="font-medium text-pretty">{title}</p>
                <div className="flex items-center gap-3 text-[0.8125rem] text-ink-soft">
                  <span className="font-mono text-xs whitespace-nowrap">{key}</span>
                  <PriorityIcon priority={priority} />
                  {due ? (
                    <span className="flex items-center gap-1 whitespace-nowrap">
                      <CalendarDays className="size-3.5" />
                      {due}
                    </span>
                  ) : null}
                  <span className="ml-auto">
                    <Avatar person={person} />
                  </span>
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
