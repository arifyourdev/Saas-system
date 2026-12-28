'use client';

import { taskPriorities } from '@saas/contracts';
import { useQuery } from '@tanstack/react-query';
import { clsx } from 'clsx';
import { X } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import { ok } from '@/api/client';
import { useApi } from '@/services';
import { Avatar } from '@/ui/avatar';
import { Button } from '@/ui/button';
import { Picker, type Option } from '@/ui/picker';
import { useOrg } from '../org/org-context';
import { useMemberName, usePeople } from '../people/people';
import { useLabels, useMilestones } from '../projects/queries';
import { LabelDot, PriorityIcon, priorityNames } from './bits';
import { useFilters } from './use-filters';

const any = 'any';

/** Filters that the board and every list have in common. */
export function FilterBar({
  projectId,
  faces = false,
  children,
}: {
  projectId?: string;
  /** Shows the people of the project, so that one click filters by one of them. */
  faces?: boolean;
  children?: ReactNode;
}) {
  const { filters, change } = useFilters();
  const labels = useLabels();
  const { priority, labelId } = filters;
  const set = Object.keys(filters).some((key) => key !== 'sort' && key !== 'state');
  return (
    <div
      role="group"
      aria-label="Filters"
      // On a phone one line that scrolls, so that the tasks begin on the first screen.
      className="flex items-center gap-2 max-sm:-mx-4 max-sm:overflow-x-auto max-sm:px-4 max-sm:py-1 max-sm:*:shrink-0 sm:flex-wrap"
    >
      {projectId && faces ? <Faces projectId={projectId} /> : null}
      <AssigneeFilter />
      <Picker
        label="Priority"
        look="filter"
        active={priority !== undefined}
        value={priority ?? any}
        options={[
          { value: any, label: 'Any priority' },
          ...taskPriorities.toReversed().map((value) => ({
            value,
            label: priorityNames[value],
            mark: <PriorityIcon priority={value} />,
          })),
        ]}
        onChange={(value) => {
          change({ priority: taskPriorities.find((one) => one === value) ?? null });
        }}
      >
        {priority ? priorityNames[priority] : 'Priority'}
      </Picker>
      <Picker
        label="Label"
        look="filter"
        searchable
        active={labelId !== undefined}
        value={labelId ?? any}
        options={[
          { value: any, label: 'Any label' },
          ...(labels.data ?? []).map(({ id, name, color }) => ({
            value: id,
            label: name,
            mark: <LabelDot color={color} />,
          })),
        ]}
        onChange={(value) => {
          change({ labelId: value === any ? null : value });
        }}
      >
        <span className="truncate">
          {labelId ? (labels.data?.find(({ id }) => id === labelId)?.name ?? 'One label') : 'Label'}
        </span>
      </Picker>
      {projectId ? <MilestoneFilter projectId={projectId} /> : null}
      {children}
      {set ? (
        <Button
          size="sm"
          look="quiet"
          onClick={() => {
            change({
              q: null,
              assignee: null,
              priority: null,
              labelId: null,
              milestoneId: null,
              statusId: null,
              category: null,
              projectId: null,
              due: null,
            });
          }}
        >
          <X aria-hidden />
          Clear
        </Button>
      ) : null}
    </div>
  );
}

const mostFaces = 6;

function Faces({ projectId }: { projectId: string }) {
  const api = useApi();
  const { orgId, me, keys } = useOrg();
  const { filters, change } = useFilters();
  const { data } = useQuery({
    queryKey: [...keys.project(projectId).people, 'faces'],
    queryFn: () =>
      ok(
        api.GET('/v1/orgs/{orgId}/projects/{projectId}/members', {
          params: { path: { orgId, projectId }, query: { limit: mostFaces + 1 } },
        }),
      ),
    staleTime: 5 * 60_000,
  });
  const people = data?.data ?? [];
  if (people.length < 2) return null;
  // Oneself first, because that is what most people look for.
  const sorted = [
    ...people.filter(({ userId }) => userId === me.userId),
    ...people.filter(({ userId }) => userId !== me.userId),
  ].slice(0, mostFaces);
  return (
    <ul aria-label="People of this project" className="mr-1 flex items-center -space-x-1 max-sm:hidden">
      {sorted.map((person) => {
        const value = person.userId === me.userId ? 'me' : person.userId;
        const chosen = filters.assignee === value || filters.assignee === person.userId;
        return (
          <li key={person.userId} className={chosen ? 'z-10' : undefined}>
            <button
              type="button"
              aria-pressed={chosen}
              title={person.displayName}
              onClick={() => {
                change({ assignee: chosen ? null : value });
              }}
              className={clsx(
                'relative block rounded-full ring-2 transition-transform duration-100 hover:z-10 hover:-translate-y-0.5',
                chosen ? 'ring-brand-ink' : 'ring-page',
              )}
            >
              <Avatar person={person} size="md" />
              <span className="sr-only">Only tasks of {person.displayName}</span>
            </button>
          </li>
        );
      })}
    </ul>
  );
}

function AssigneeFilter() {
  const { filters, change } = useFilters();
  const { me } = useOrg();
  const [text, setText] = useState('');
  const [touched, setTouched] = useState(false);
  const { people, pending } = usePeople(text, touched);
  const { assignee } = filters;
  const other = assignee === undefined || assignee === 'me' || assignee === 'none' ? null : assignee;
  const name = useMemberName(other, people);
  const persons = people.filter(({ userId }) => userId !== me.userId && userId !== other);
  const options: Option[] = [
    ...(text === ''
      ? [
          { value: any, label: 'Anyone' },
          { value: 'me', label: 'Me', mark: <Avatar person={me} /> },
          { value: 'none', label: 'Nobody', mark: <Avatar person={null} /> },
        ]
      : []),
    ...[...(other ? [{ userId: other, displayName: name ?? 'Someone' }] : []), ...persons].map((person) => ({
      value: person.userId,
      label: person.displayName,
      mark: <Avatar person={person} />,
    })),
  ];
  const chosen =
    { me: 'Assigned to me', none: 'Assigned to nobody' }[assignee ?? ''] ??
    `Assigned to ${name ?? 'someone'}`;
  return (
    <div
      onFocus={() => {
        setTouched(true);
      }}
    >
      <Picker
        label="Assignee"
        look="filter"
        active={assignee !== undefined}
        value={assignee ?? any}
        options={options}
        search={{ value: text, onChange: setText, pending }}
        onChange={(value) => {
          change({ assignee: value === any ? null : value });
        }}
      >
        <span className="truncate">{assignee ? chosen : 'Assignee'}</span>
      </Picker>
    </div>
  );
}

function MilestoneFilter({ projectId }: { projectId: string }) {
  const { filters, change } = useFilters();
  const milestones = useMilestones(projectId);
  const { milestoneId } = filters;
  if (!milestones.data?.length && !milestoneId) return null;
  return (
    <Picker
      label="Milestone"
      look="filter"
      active={milestoneId !== undefined}
      value={milestoneId ?? any}
      options={[
        { value: any, label: 'Any milestone' },
        { value: 'none', label: 'Without a milestone' },
        ...(milestones.data ?? []).map(({ id, name }) => ({ value: id, label: name })),
      ]}
      onChange={(value) => {
        change({ milestoneId: value === any ? null : value });
      }}
    >
      <span className="truncate">
        {milestoneId === 'none'
          ? 'Without a milestone'
          : milestoneId
            ? (milestones.data?.find(({ id }) => id === milestoneId)?.name ?? 'One milestone')
            : 'Milestone'}
      </span>
    </Picker>
  );
}
