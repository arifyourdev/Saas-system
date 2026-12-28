'use client';

import { createProjectSchema, type CreateProject, type Project } from '@saas/contracts';
import { Lock, Plus } from 'lucide-react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import type { z } from 'zod';

import { ok } from '@/api/client';
import { isProblem } from '@/api/problem';
import { useAction } from '@/api/use-action';
import { useList } from '@/api/use-list';
import { useDebounced } from '@/lib/use-debounced';
import { Avatar } from '@/ui/avatar';
import { Badge } from '@/ui/badge';
import { Button } from '@/ui/button';
import { Dialog, useOpen } from '@/ui/dialog';
import { TextAreaField, TextField } from '@/ui/field';
import { Form, orLeftOut, orNull } from '@/ui/form';
import { Empty, Loaded, More } from '@/ui/loaded';
import { Page } from '@/ui/page';
import { Picker, PickerField } from '@/ui/picker';
import { SearchInput } from '@/ui/search-input';
import { Tile } from '@/ui/tile';
import { LimitReached } from '../billing/limit-reached';
import { useOrg } from '../org/org-context';
import { DueDay } from '../tasks/bits';
import { projectStatusLook, visibilityNames } from './project-status';

const views = {
  mine: { label: 'Your projects', query: { mine: 'true' } },
  all: { label: 'All open to you', query: {} },
  archived: { label: 'Archived', query: { archived: 'true' } },
} as const;
type View = keyof typeof views;

export function ProjectsPage() {
  const { orgId, can, keys } = useOrg();
  const creating = useOpen();
  const [view, setView] = useState<View>('all');
  const [text, setText] = useState('');
  const q = useDebounced(text.trim()) || undefined;
  const query = { ...views[view].query, q, limit: 50 };
  const projects = useList<Project>(
    [...keys.projects, query],
    (api, cursor) =>
      ok(api.GET('/v1/orgs/{orgId}/projects', { params: { path: { orgId }, query: { ...query, cursor } } })),
    { keepPrevious: true },
  );
  const create = can('project.create') ? (
    <Button look="primary" onClick={creating.show}>
      <Plus aria-hidden />
      New project
    </Button>
  ) : null;
  return (
    <Page title="Projects" actions={create}>
      <div className="flex flex-wrap items-center gap-2">
        <SearchInput label="Search projects" value={text} onChange={setText} />
        <Picker
          label="Which projects"
          look="filter"
          value={view}
          options={Object.entries(views).map(([value, { label }]) => ({ value, label }))}
          onChange={(value) => {
            setView(value as View);
          }}
        />
      </div>
      <Loaded query={projects}>
        {(list) =>
          list.length === 0 ? (
            q || view !== 'all' ? (
              <Empty title="No project matches">Try another name or another list.</Empty>
            ) : (
              <Empty title="No projects yet" action={create}>
                A project holds the tasks for one goal, and has its own board, people and milestones.
              </Empty>
            )
          ) : (
            <ul aria-label="Projects" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {list.map((project) => (
                <ProjectCard key={project.id} project={project} />
              ))}
            </ul>
          )
        }
      </Loaded>
      <More query={projects} />
      <NewProject {...creating} />
    </Page>
  );
}

export function ProjectCard({ project }: { project: Project }) {
  const { orgId } = useOrg();
  const { id, key, name, status, visibility, lead, dueDate, archivedAt } = project;
  const look = projectStatusLook[status];
  return (
    <li className="relative grid content-between gap-5 rounded-xl border border-line bg-panel p-4 transition-shadow duration-150 hover:shadow-lift">
      <div className="flex items-center gap-3">
        <Tile id={id} text={key} size="lg" />
        <div className="grid min-w-0">
          <Link
            href={`/orgs/${orgId}/projects/${id}`}
            className="line-clamp-2 text-base leading-snug font-semibold tracking-tight wrap-anywhere outline-none after:absolute after:inset-0 after:rounded-xl focus-visible:after:outline-2 focus-visible:after:outline-brand-ink"
          >
            {name}
          </Link>
          <span className="text-xs font-medium text-ink-soft">{key}</span>
        </div>
      </div>
      <div className="flex min-h-6 flex-wrap items-center gap-2.5">
        {archivedAt ? <Badge>Archived</Badge> : <Badge tone={look.tone}>{look.name}</Badge>}
        {visibility === 'private' ? (
          <Badge>
            <Lock aria-hidden className="size-3" />
            Private
          </Badge>
        ) : null}
        {dueDate ? <DueDay day={dueDate} closed={status === 'completed' || status === 'cancelled'} /> : null}
        <span className="ml-auto">{lead ? <Avatar person={lead} alone /> : null}</span>
      </div>
    </li>
  );
}

function NewProject({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { orgId, keys } = useOrg();
  const router = useRouter();
  const [visibility, setVisibility] = useState<Project['visibility']>('org');
  const create = useAction({
    run: (api, body: CreateProject) =>
      ok(api.POST('/v1/orgs/{orgId}/projects', { params: { path: { orgId } }, body })),
    stale: [keys.projects, keys.usage],
    onDone: ({ id }) => {
      router.push(`/orgs/${orgId}/projects/${id}/board`);
    },
    quiet: true,
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="New project">
      <Form<z.ZodType<CreateProject>>
        schema={createProjectSchema}
        prepare={({ name, key, description, dueDate }) => ({
          name,
          key: typeof key === 'string' ? orLeftOut(key.toUpperCase()) : undefined,
          description,
          dueDate: orNull(dueDate),
          visibility,
        })}
        submitLabel="Create project"
        submit={create.mutateAsync}
        describe={(error) => (isProblem(error, 'limit_reached') ? <LimitReached error={error} /> : null)}
      >
        <TextField name="name" label="Name" autoFocus placeholder="Website relaunch" />
        <TextField
          name="key"
          label="Key"
          maxLength={10}
          placeholder="WEB"
          hint="Starts every task number, as in WEB-42. Made from the name if you leave it empty, and fixed after that."
        />
        <TextAreaField name="description" label="Description" rows={3} />
        <PickerField
          name="visibility"
          label="Who can see it"
          options={Object.entries(visibilityNames).map(([value, label]) => ({ value, label }))}
          value={visibility}
          onChange={(value) => {
            setVisibility(value === 'private' ? 'private' : 'org');
          }}
        />
        <TextField name="dueDate" label="Due" type="date" />
      </Form>
    </Dialog>
  );
}
