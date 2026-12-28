'use client';

import { Autocomplete } from '@base-ui/react/autocomplete';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { clsx } from 'clsx';
import { Search as SearchIcon } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { useEffect, useRef, useState } from 'react';

import { ok } from '@/api/client';
import { useDebounced } from '@/lib/use-debounced';
import { useApi } from '@/services';
import { Tile } from '@/ui/tile';
import { useFirstProjects } from '../projects/queries';
import { StatusChip, TaskMark } from '../tasks/bits';
import { useOrg } from './org-context';

interface Found {
  id: string;
  href: string;
  key: string;
  name: string;
  mark: React.ReactNode;
  end?: React.ReactNode;
}
interface Group {
  label: string;
  items: Found[];
}

/** Shows the best matches while someone types. Enter shows all of them on a page, with filters. */
export function Search() {
  const { orgId, keys } = useOrg();
  const api = useApi();
  const router = useRouter();
  const field = useRef<HTMLInputElement>(null);
  const [text, setText] = useState('');
  const [open, setOpen] = useState(false);
  const q = useDebounced(text.trim());
  const wanted = q.length > 1;
  const projects = useFirstProjects(open);
  const tasks = useQuery({
    queryKey: [...keys.tasks, 'top', q],
    queryFn: () =>
      ok(api.GET('/v1/orgs/{orgId}/tasks', { params: { path: { orgId }, query: { q, limit: 7 } } })),
    enabled: open && wanted,
    placeholderData: keepPreviousData,
  });

  useEffect(() => {
    const focus = (event: KeyboardEvent) => {
      if (event.key.toLowerCase() !== 'k' || !(event.ctrlKey || event.metaKey) || event.shiftKey) return;
      event.preventDefault();
      field.current?.focus();
      field.current?.select();
    };
    document.addEventListener('keydown', focus);
    return () => {
      document.removeEventListener('keydown', focus);
    };
  }, []);

  const words = text.trim().toLowerCase();
  const near = (projects.data ?? []).filter(
    ({ key, name }) => words !== '' && `${key} ${name}`.toLowerCase().includes(words),
  );
  const groups: Group[] = [
    {
      label: 'Projects',
      items: near.slice(0, 3).map(({ id, key, name }) => ({
        ...{ id, key, name, href: `/orgs/${orgId}/projects/${id}` },
        mark: <Tile id={id} text={key} size="xs" />,
      })),
    },
    {
      label: 'Tasks',
      items: (wanted ? (tasks.data?.data ?? []) : []).map((task) => ({
        ...{ id: task.id, key: task.key, name: task.title, href: `/orgs/${orgId}/tasks/${task.id}` },
        mark: <TaskMark subtask={task.parentId !== null} />,
        end: <StatusChip status={task.status} />,
      })),
    },
  ].filter(({ items }) => items.length > 0);
  const searching = text.trim() !== q || tasks.isFetching;

  return (
    <form
      role="search"
      className="w-full max-w-2xl min-w-0"
      onSubmit={(event) => {
        event.preventDefault();
        if (!text.trim()) return;
        setOpen(false);
        router.push(`/orgs/${orgId}/tasks?q=${encodeURIComponent(text.trim())}`);
      }}
    >
      <Autocomplete.Root
        items={groups}
        mode="none"
        value={text}
        onValueChange={(value, { reason }) => {
          // Choosing a match opens it and leaves the words alone.
          if (reason !== 'item-press') setText(value);
        }}
        itemToStringValue={({ name }: Found) => name}
        open={open && words !== ''}
        onOpenChange={setOpen}
      >
        <Autocomplete.InputGroup className="flex h-8.5 items-center gap-2 rounded-md border border-line-strong/45 bg-panel px-2.5 transition-colors duration-100 focus-within:border-brand-ink focus-within:outline focus-within:outline-brand-ink hover:border-line-strong/80 pointer-coarse:h-10">
          <SearchIcon aria-hidden className="size-4 shrink-0 text-ink-soft" />
          <Autocomplete.Input
            ref={field}
            type="search"
            aria-label="Search tasks"
            maxLength={200}
            placeholder="Search tasks, or go to WEB-42"
            className="min-w-0 flex-1 bg-transparent outline-none text-ellipsis placeholder:text-ink-soft pointer-coarse:text-base"
          />
          <kbd
            aria-hidden
            className="hidden rounded-sm border border-line px-1.5 py-px font-sans text-[0.6875rem] text-ink-soft xl:block"
          >
            Ctrl K
          </kbd>
        </Autocomplete.InputGroup>
        <Autocomplete.Portal>
          <Autocomplete.Positioner sideOffset={6} className="z-50 w-(--anchor-width) outline-none">
            <Autocomplete.Popup className="max-h-(--available-height) overflow-y-auto rounded-lg border border-line bg-raised p-1.5 shadow-float">
              <Autocomplete.Status className="px-2 py-1.5 text-ink-soft empty:hidden">
                {groups.length > 0
                  ? null
                  : searching
                    ? 'Searching…'
                    : wanted
                      ? 'Nothing found'
                      : 'Type one more letter'}
              </Autocomplete.Status>
              <Autocomplete.List>
                {(group: Group) => (
                  <Autocomplete.Group key={group.label} items={group.items} className="not-first:mt-1">
                    <Autocomplete.GroupLabel className="px-2 py-1 text-xs font-medium text-ink-soft">
                      {group.label}
                    </Autocomplete.GroupLabel>
                    <Autocomplete.Collection>
                      {(item: Found) => <Match key={item.id} item={item} />}
                    </Autocomplete.Collection>
                  </Autocomplete.Group>
                )}
              </Autocomplete.List>
              <p className="mt-1 border-t border-line px-2 pt-2 pb-1 text-xs text-ink-soft">
                Press Enter to see every match
              </p>
            </Autocomplete.Popup>
          </Autocomplete.Positioner>
        </Autocomplete.Portal>
      </Autocomplete.Root>
    </form>
  );
}

function Match({ item }: { item: Found }) {
  const router = useRouter();
  return (
    <Autocomplete.Item
      value={item}
      onClick={() => {
        router.push(item.href);
      }}
      className={clsx(
        'flex cursor-default items-center gap-2.5 rounded-md px-2 py-1.5 outline-none select-none',
        'data-highlighted:bg-hover pointer-coarse:py-2.5',
      )}
    >
      {item.mark}
      <span className="min-w-0 flex-1 truncate">{item.name}</span>
      <span className="shrink-0 text-xs text-ink-soft">{item.key}</span>
      {item.end}
    </Autocomplete.Item>
  );
}
