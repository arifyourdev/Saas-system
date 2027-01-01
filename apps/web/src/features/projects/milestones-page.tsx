'use client';

import { createMilestoneSchema, updateMilestoneSchema, type Milestone } from '@saas/contracts';
import { CircleCheck, Flag, MoreHorizontal, Pencil, Plus, RotateCcw, Trash2 } from 'lucide-react';
import Link from 'next/link';

import { ifVersion, ok } from '@/api/client';
import { useAction } from '@/api/use-action';
import { formatMomentDay, plural } from '@/lib/format';
import { Badge } from '@/ui/badge';
import { Button, IconButton } from '@/ui/button';
import { Confirm, Dialog, useOpen } from '@/ui/dialog';
import { TextAreaField, TextField } from '@/ui/field';
import { Form, orNull } from '@/ui/form';
import { Empty, Loaded } from '@/ui/loaded';
import { Menu, MenuItem } from '@/ui/menu';
import { ProgressBar } from '@/ui/meter';
import { Row, Rows } from '@/ui/page';
import { useOrg } from '../org/org-context';
import { DueDay } from '../tasks/bits';
import { useProjectState } from './project-shell';
import { useMilestones } from './queries';

export function MilestonesPage() {
  const { project, may } = useProjectState();
  const milestones = useMilestones(project.id, 'progress');
  const creating = useOpen();
  const mayManage = may('milestone.manage');
  const create = mayManage ? (
    <Button size="sm" onClick={creating.show}>
      <Plus aria-hidden />
      New milestone
    </Button>
  ) : null;
  return (
    <div className="grid max-w-4xl gap-4 p-4 sm:p-6">
      <Loaded query={milestones}>
        {(list) =>
          list.length === 0 ? (
            <Empty title="No milestones yet" action={create}>
              A milestone is a goal with a date, such as a release. Tasks that belong to it show how far you
              are.
            </Empty>
          ) : (
            <>
              <div>{create}</div>
              <Rows label="Milestones">
                {list.map((milestone) => (
                  <Entry
                    key={milestone.id}
                    milestone={milestone}
                    projectId={project.id}
                    mayManage={mayManage}
                  />
                ))}
              </Rows>
            </>
          )
        }
      </Loaded>
      <MilestoneDialog {...creating} projectId={project.id} />
    </div>
  );
}

function Entry({
  milestone,
  projectId,
  mayManage,
}: {
  milestone: Milestone;
  projectId: string;
  mayManage: boolean;
}) {
  const { orgId, keys } = useOrg();
  const editing = useOpen();
  const removing = useOpen();
  const { id, name, description, dueDate, completedAt, tasks, version } = milestone;
  const path = { orgId, projectId, milestoneId: id };
  const stale = [keys.project(projectId).milestones, keys.tasks];
  const total = tasks.open + tasks.closed;
  const complete = useAction({
    run: (api, completed: boolean) =>
      ok(
        api.PATCH('/v1/orgs/{orgId}/projects/{projectId}/milestones/{milestoneId}', {
          params: { path, header: ifVersion(version) },
          body: { completed },
        }),
      ),
    stale,
  });
  const remove = useAction({
    run: (api) =>
      ok(api.DELETE('/v1/orgs/{orgId}/projects/{projectId}/milestones/{milestoneId}', { params: { path } })),
    stale: [...stale, keys.anyTask],
    onDone: removing.close,
  });
  return (
    <Row className="py-3">
      {completedAt ? (
        <CircleCheck aria-hidden className="size-4.5 text-good" />
      ) : (
        <Flag aria-hidden className="size-4.5 text-ink-soft" />
      )}
      <div className="grid min-w-0 flex-1 basis-60 gap-1">
        <div className="flex flex-wrap items-center gap-x-3">
          <Link
            href={`/orgs/${orgId}/projects/${projectId}/list?milestoneId=${id}&state=all`}
            className="truncate rounded-sm font-medium hover:underline"
          >
            {name}
          </Link>
          {completedAt ? (
            <Badge tone="good">Reached {formatMomentDay(completedAt)}</Badge>
          ) : dueDate ? (
            <DueDay day={dueDate} />
          ) : null}
        </div>
        {description ? <p className="line-clamp-2 text-ink-soft">{description}</p> : null}
      </div>
      <div className="grid w-44 gap-1.5">
        <span className="text-[0.8125rem] text-ink-soft">
          {total === 0 ? 'No tasks yet' : `${tasks.closed} of ${plural(total, 'task')} finished`}
        </span>
        <ProgressBar value={tasks.closed} max={total} label={`Progress of ${name}`} />
      </div>
      {mayManage ? (
        <Menu
          trigger={
            <IconButton label={`Actions for ${name}`}>
              <MoreHorizontal />
            </IconButton>
          }
        >
          <MenuItem
            onClick={() => {
              complete.mutate(completedAt === null);
            }}
          >
            {completedAt ? <RotateCcw aria-hidden /> : <CircleCheck aria-hidden />}
            {completedAt ? 'Open again' : 'Mark as reached'}
          </MenuItem>
          <MenuItem onClick={editing.show}>
            <Pencil aria-hidden />
            Edit
          </MenuItem>
          <MenuItem danger onClick={removing.show}>
            <Trash2 aria-hidden />
            Delete
          </MenuItem>
        </Menu>
      ) : null}
      <MilestoneDialog {...editing} projectId={projectId} milestone={milestone} />
      <Confirm
        {...removing}
        title={`Delete ${name}?`}
        confirmLabel="Delete milestone"
        danger
        pending={remove.isPending}
        onConfirm={() => {
          remove.mutate();
        }}
      >
        <p>Its {plural(total, 'task')} stay, without a milestone.</p>
      </Confirm>
    </Row>
  );
}

interface MilestoneDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
  milestone?: Milestone;
}

function MilestoneDialog({ open, onOpenChange, projectId, milestone }: MilestoneDialogProps) {
  const { orgId, keys } = useOrg();
  const path = { orgId, projectId };
  const save = useAction({
    run: (api, value: { name: string; description: string; dueDate: string | null }) =>
      milestone
        ? ok(
            api.PATCH('/v1/orgs/{orgId}/projects/{projectId}/milestones/{milestoneId}', {
              params: { path: { ...path, milestoneId: milestone.id }, header: ifVersion(milestone.version) },
              body: value,
            }),
          )
        : ok(api.POST('/v1/orgs/{orgId}/projects/{projectId}/milestones', { params: { path }, body: value })),
    stale: [keys.project(projectId).milestones],
    onDone: () => {
      onOpenChange(false);
    },
    quiet: true,
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={milestone ? 'Edit milestone' : 'New milestone'}>
      <Form
        schema={milestone ? updateMilestoneSchema.required({ name: true }) : createMilestoneSchema}
        prepare={({ name, description, dueDate }) => ({ name, description, dueDate: orNull(dueDate) })}
        submitLabel={milestone ? 'Save' : 'Create milestone'}
        submit={({ name, description = '', dueDate = null }) =>
          save.mutateAsync({ name, description, dueDate })
        }
      >
        <TextField
          name="name"
          label="Name"
          autoFocus
          defaultValue={milestone?.name}
          placeholder="Public launch"
        />
        <TextField name="dueDate" label="Date" type="date" defaultValue={milestone?.dueDate ?? ''} />
        <TextAreaField
          name="description"
          label="Description"
          rows={3}
          defaultValue={milestone?.description}
        />
      </Form>
    </Dialog>
  );
}
