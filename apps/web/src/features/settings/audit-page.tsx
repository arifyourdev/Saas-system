'use client';

import type { AuditEntry, Person } from '@saas/contracts';
import { X } from 'lucide-react';
import { useState } from 'react';

import { ok } from '@/api/client';
import { useList } from '@/api/use-list';
import { formatMoment } from '@/lib/format';
import { Avatar } from '@/ui/avatar';
import { Button } from '@/ui/button';
import { controlClass } from '@/ui/field';
import { Empty, Loaded, More } from '@/ui/loaded';
import { Section } from '@/ui/page';
import { Picker } from '@/ui/picker';
import { Title } from '@/ui/title';
import { useOrg } from '../org/org-context';
import { useFirstMembers, useMemberName } from '../people/people';
import { PersonPicker } from '../people/person-picker';
import { useFirstProjects, useProject } from '../projects/queries';
import { useRoles } from '../roles/queries';
import { useTeams } from '../teams/queries';
import { describeAction, describeDetails, type Detail } from './audit-text';

const any = 'any';
const targets = [
  { value: any, label: 'Everything' },
  { value: 'member', label: 'Members' },
  { value: 'invitation', label: 'Invitations' },
  { value: 'role', label: 'Roles' },
  { value: 'team', label: 'Teams' },
  { value: 'project', label: 'Projects' },
  { value: 'organization', label: 'Organization' },
  { value: 'subscription', label: 'Plan' },
  { value: 'attachment', label: 'Files' },
];

export function AuditPage() {
  const { orgId, keys } = useOrg();
  const [targetType, setTargetType] = useState(any);
  const [person, setPerson] = useState<Person | null>(null);
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const query = {
    targetType: targetType === any ? undefined : targetType,
    actorUserId: person?.userId,
    from: startOf(from, 0),
    // The last day counts too.
    to: startOf(to, 1),
    limit: 50,
  };
  const entries = useList<AuditEntry>([...keys.auditLog, query], (api, cursor) =>
    ok(api.GET('/v1/orgs/{orgId}/audit-log', { params: { path: { orgId }, query: { ...query, cursor } } })),
  );
  const filtered = targetType !== any || person !== null || from !== '' || to !== '';
  return (
    <>
      <Title text="Audit log" />
      <Section
        title="Audit log"
        description="Who changed members, access, projects and settings. Entries cannot be changed. The plan says how long they are kept."
      >
        <div role="group" aria-label="Filters" className="flex flex-wrap items-center gap-2">
          <Picker label="About" look="filter" value={targetType} options={targets} onChange={setTargetType} />
          <PersonPicker
            label="Who did it"
            look="filter"
            nobody="By anyone"
            value={person}
            onChange={setPerson}
          />
          <DayField label="From" value={from} max={to} onChange={setFrom} />
          <DayField label="To" value={to} min={from} onChange={setTo} />
          {filtered ? (
            <Button
              size="sm"
              look="quiet"
              onClick={() => {
                setTargetType(any);
                setPerson(null);
                setFrom('');
                setTo('');
              }}
            >
              <X aria-hidden />
              Clear
            </Button>
          ) : null}
        </div>
        <Loaded query={entries}>
          {(list) =>
            list.length === 0 ? (
              <Empty title={filtered ? 'Nothing matches' : 'Nothing yet'} />
            ) : (
              <ul
                aria-label="Entries"
                className="divide-y divide-line overflow-hidden rounded-lg border border-line bg-panel"
              >
                {list.map((entry) => (
                  <Entry key={entry.id} entry={entry} />
                ))}
              </ul>
            )
          }
        </Loaded>
        <More query={entries} />
      </Section>
    </>
  );
}

/** Midnight where this person is, some days after the day they chose. */
function startOf(day: string, daysLater: number): string | undefined {
  const [year, month, date] = day.split('-').map(Number);
  if (!year || !month || !date) return undefined;
  return new Date(year, month - 1, date + daysLater).toISOString();
}

interface DayFieldProps {
  label: string;
  value: string;
  min?: string;
  max?: string;
  onChange: (day: string) => void;
}
function DayField({ label, value, min, max, onChange }: DayFieldProps) {
  return (
    <label className="flex items-center gap-2 text-ink-soft">
      {label}
      <input
        type="date"
        value={value}
        min={min || undefined}
        max={max || undefined}
        className={`${controlClass} h-8 w-auto! pointer-coarse:h-10`}
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
    </label>
  );
}

const others: Record<Exclude<AuditEntry['actorType'], 'user'>, string> = {
  support: 'Our support',
  ai: 'The AI assistant',
  system: 'The system',
};

function Entry({ entry }: { entry: AuditEntry }) {
  const { actor, actorType, action, at, ip } = entry;
  const who = actor?.displayName ?? (actorType === 'user' ? 'A deleted account' : others[actorType]);
  const details = describeDetails(entry);
  return (
    <li className="flex gap-3 px-3 py-2.5 sm:px-4">
      <span className="pt-0.5">
        <Avatar person={actor} />
      </span>
      <div className="grid min-w-0 flex-1 gap-0.5">
        <p className="wrap-anywhere">
          <span className="font-medium">{who}</span> {describeAction(action)}
        </p>
        {details.length > 0 ? (
          <dl className="grid gap-0.5 text-ink-soft">
            {details.map((detail) => (
              <div key={detail.name} className="flex flex-wrap gap-x-1.5 wrap-anywhere">
                <dt>{detail.name}:</dt>
                <dd className="text-ink">
                  <Values detail={detail} />
                </dd>
              </div>
            ))}
          </dl>
        ) : null}
        <p className="text-[0.8125rem] text-ink-soft">
          <time dateTime={at}>{formatMoment(at)}</time>
          {ip ? ` · ${ip}` : null}
        </p>
      </div>
    </li>
  );
}

function Values({ detail: { values, kind } }: { detail: Detail }) {
  const [before, after] = values;
  const show = (value = '') => (kind === 'text' ? value : <Name id={value} kind={kind} />);
  if (after === undefined) return show(before);
  return (
    <>
      {show(before)} <span aria-label="to">→</span> {show(after)}
    </>
  );
}

type Named = Exclude<Detail['kind'], 'text'>;
const names: Record<Named, (props: { id: string }) => string> = {
  role: RoleName,
  person: PersonNameOf,
  team: TeamName,
  project: ProjectName,
};
/** Reads the name it has now. "None" stands for no role before. */
function Name({ id, kind }: { id: string; kind: Named }) {
  const Found = names[kind];
  return id.includes('-') ? <Found id={id} /> : id;
}
function RoleName({ id }: { id: string }) {
  return useRoles().data?.find((role) => role.id === id)?.name ?? 'a deleted role';
}
function PersonNameOf({ id }: { id: string }) {
  const members = useFirstMembers();
  return useMemberName(members.isPending ? null : id, members.data) ?? 'someone who is not a member';
}
function TeamName({ id }: { id: string }) {
  return useTeams().data?.find((team) => team.id === id)?.name ?? 'a deleted team';
}
function ProjectName({ id }: { id: string }) {
  const projects = useFirstProjects();
  const known = projects.data?.find((project) => project.id === id)?.name;
  const other = useProject(id, !projects.isPending && known === undefined);
  return known ?? other.data?.name ?? 'a project that you cannot see';
}
