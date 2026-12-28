'use client';

import { taskPriorities } from '@saas/contracts';
import { X } from 'lucide-react';
import { useState, type ReactNode } from 'react';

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
export function FilterBar({ projectId, children }: { projectId?: string; children?: ReactNode }) {
  const { filters, change } = useFilters();
  const labels = useLabels();
  const { priority, labelId } = filters;
  const set = Object.keys(filters).some((key) => key !== 'sort' && key !== 'state');
  return (
    <div role="group" aria-label="Filters" className="flex flex-wrap items-center gap-2">
      <AssigneeFilter />
      <Picker
        label="Priority"
        look="filter"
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
        <span className={priority ? 'font-medium' : ''}>
          {priority ? priorityNames[priority] : 'Priority'}
        </span>
      </Picker>
      <Picker
        label="Label"
        look="filter"
        searchable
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
        <span className={labelId ? 'truncate font-medium' : ''}>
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
        value={assignee ?? any}
        options={options}
        search={{ value: text, onChange: setText, pending }}
        onChange={(value) => {
          change({ assignee: value === any ? null : value });
        }}
      >
        <span className={assignee ? 'truncate font-medium' : ''}>{assignee ? chosen : 'Assignee'}</span>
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
      <span className={milestoneId ? 'truncate font-medium' : ''}>
        {milestoneId === 'none'
          ? 'Without a milestone'
          : milestoneId
            ? (milestones.data?.find(({ id }) => id === milestoneId)?.name ?? 'One milestone')
            : 'Milestone'}
      </span>
    </Picker>
  );
}
