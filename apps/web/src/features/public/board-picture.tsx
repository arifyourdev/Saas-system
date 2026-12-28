import { clsx } from 'clsx';
import { CalendarDays } from 'lucide-react';

import { Avatar } from '@/ui/avatar';
import { Badge } from '@/ui/badge';
import { Tile } from '@/ui/tile';
import { PriorityIcon, StatusIcon, TaskMark } from '../tasks/bits';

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
      className="overflow-hidden rounded-xl border border-line bg-page shadow-float select-none"
    >
      <div aria-hidden className="grid gap-3 border-b border-line px-4 pt-4 sm:px-5">
        <div className="flex items-center gap-3">
          <Tile id="0006" text="WEB" size="md" />
          <span className="text-lg font-semibold tracking-tight whitespace-nowrap">Website relaunch</span>
          <span className="max-sm:hidden">
            <Badge tone="brand">Active</Badge>
          </span>
          <span className="ml-auto flex -space-x-1">
            {[ann, ben, chloe].map((person) => (
              <span key={person.userId} className="rounded-full ring-2 ring-page">
                <Avatar person={person} size="md" />
              </span>
            ))}
          </span>
        </div>
        <div className="flex gap-5 text-ink-soft">
          {['Summary', 'Board', 'List', 'Milestones'].map((tab) => (
            <span
              key={tab}
              className={clsx(
                'pb-2 font-medium',
                tab === 'Board' && 'border-b-2 border-brand-ink text-brand-ink',
              )}
            >
              {tab}
            </span>
          ))}
        </div>
      </div>
      <div aria-hidden className="grid grid-cols-[repeat(3,minmax(13rem,1fr))] gap-3 p-3 sm:p-5">
        {columns.map(({ name, category, cards }) => (
          <div key={name} className="grid content-start gap-2 rounded-lg bg-sunken p-2">
            <p className="flex items-center gap-2 px-1.5 py-1 font-medium">
              <StatusIcon category={category} />
              {name}
              <span className="rounded-sm bg-hover px-1.5 text-xs leading-5 text-ink-soft">
                {cards.length}
              </span>
            </p>
            {cards.map(({ key, title, priority, due, person }) => (
              <div key={key} className="grid gap-2.5 rounded-md bg-panel p-3 shadow-card">
                <p className="font-medium text-pretty">{title}</p>
                {due ? (
                  <span className="flex h-5 w-fit items-center gap-1 rounded-sm border border-line px-1 text-xs whitespace-nowrap text-ink-soft">
                    <CalendarDays className="size-3.5" />
                    {due}
                  </span>
                ) : null}
                <div className="flex items-center gap-2 text-xs font-medium text-ink-soft">
                  <TaskMark subtask={false} />
                  <span className="mr-auto whitespace-nowrap">{key}</span>
                  <PriorityIcon priority={priority} />
                  <Avatar person={person} />
                </div>
              </div>
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
