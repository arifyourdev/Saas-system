'use client';

import { createTaskSchema, type CreateTask, type Person, type TaskPriority } from '@saas/contracts';
import { taskPriorities } from '@saas/contracts';
import { useState } from 'react';
import type { z } from 'zod';

import { ok } from '@/api/client';
import { useAction } from '@/api/use-action';
import { useServices } from '@/services';
import { ButtonLink } from '@/ui/button';
import { Dialog } from '@/ui/dialog';
import { TextAreaField, TextField } from '@/ui/field';
import { Form, orNull } from '@/ui/form';
import { Empty, Skeleton } from '@/ui/loaded';
import { Notice } from '@/ui/notice';
import { Picker, PickerField } from '@/ui/picker';
import { Tile } from '@/ui/tile';
import { useOrg } from '../org/org-context';
import { PersonPicker } from '../people/person-picker';
import { mayIn } from '../projects/may';
import { useFirstProjects, useProject, useStatuses } from '../projects/queries';
import { PriorityIcon, priorityNames, StatusIcon } from './bits';
import { useTaskCache } from './cache';

interface NewTaskProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  /** Where the person is, if that is in a project. */
  projectId: string | null;
}

export function NewTaskDialog({ open, onOpenChange, projectId }: NewTaskProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="New task" wide>
      <ChooseProject
        here={projectId}
        onDone={() => {
          onOpenChange(false);
        }}
      />
    </Dialog>
  );
}

function ChooseProject({ here, onDone }: { here: string | null; onDone: () => void }) {
  const { orgId } = useOrg();
  const projects = useFirstProjects();
  const [chosen, setChosen] = useState(here);
  const projectId = chosen ?? projects.data?.[0]?.id ?? null;
  const project = useProject(projectId ?? '', projectId !== null);
  const listed = projects.data ?? [];
  // Someone can be in a project that is not among the first ones.
  const all =
    project.data && !listed.some(({ id }) => id === project.data.id) ? [project.data, ...listed] : listed;
  if (projects.data && all.length === 0) {
    return (
      <Empty
        title="There is no project yet"
        action={
          <ButtonLink href={`/orgs/${orgId}/projects`} onClick={onDone}>
            Go to projects
          </ButtonLink>
        }
      >
        A task always belongs to a project.
      </Empty>
    );
  }
  const refused = project.data !== undefined && !mayIn(project.data)('task.create');
  return (
    <div className="grid gap-5">
      <div className="grid gap-1.5 border-b border-line pb-5">
        <span aria-hidden className="font-medium">
          Project
        </span>
        <Picker
          label="Project"
          searchable
          value={projectId}
          options={all.map(({ id, key, name }) => ({
            value: id,
            label: name,
            mark: <Tile id={id} text={key} size="xs" />,
          }))}
          onChange={setChosen}
        />
      </div>
      {refused ? (
        <Notice>You can read this project, but not add tasks to it. Choose another one.</Notice>
      ) : projectId ? (
        <NewTaskForm key={projectId} projectId={projectId} onDone={onDone} />
      ) : (
        <Skeleton rows={4} />
      )}
    </div>
  );
}

function NewTaskForm({ projectId, onDone }: { projectId: string; onDone: () => void }) {
  const { orgId } = useOrg();
  const { toasts } = useServices();
  const { recount } = useTaskCache();
  const statuses = useStatuses(projectId);
  const [statusId, setStatusId] = useState<string | null>(null);
  const [priority, setPriority] = useState<TaskPriority>('none');
  const [assignee, setAssignee] = useState<Person | null>(null);
  const create = useAction({
    run: (api, body: CreateTask) =>
      ok(
        api.POST('/v1/orgs/{orgId}/projects/{projectId}/tasks', {
          params: { path: { orgId, projectId } },
          body,
        }),
      ),
    onDone: ({ key }) => {
      toasts.good(`${key} is created`);
      recount(projectId);
      onDone();
    },
    quiet: true,
  });
  return (
    <Form<z.ZodType<CreateTask>>
      schema={createTaskSchema}
      prepare={({ title, description, dueDate }) => ({
        title,
        description,
        dueDate: orNull(dueDate),
        priority,
        assigneeUserId: assignee?.userId ?? null,
        statusId: statusId ?? undefined,
      })}
      submitLabel="Create task"
      submit={create.mutateAsync}
    >
      <TextField name="title" label="Title" autoFocus maxLength={300} />
      <TextAreaField name="description" label="Description" rows={4} hint="Markdown works here." />
      <div className="grid gap-4 sm:grid-cols-2">
        <PickerField
          name="statusId"
          label="Status"
          options={(statuses.data ?? []).map(({ id, name, category }) => ({
            value: id,
            label: name,
            mark: <StatusIcon category={category} />,
          }))}
          value={statusId ?? statuses.data?.[0]?.id ?? null}
          onChange={setStatusId}
        />
        <PickerField
          name="priority"
          label="Priority"
          options={taskPriorities.toReversed().map((value) => ({
            value,
            label: priorityNames[value],
            mark: <PriorityIcon priority={value} />,
          }))}
          value={priority}
          onChange={(value) => {
            setPriority(taskPriorities.find((one) => one === value) ?? 'none');
          }}
        />
        <div className="grid content-start gap-1.5">
          <span aria-hidden className="font-medium">
            Assignee
          </span>
          <PersonPicker label="Assignee" look="field" value={assignee} onChange={setAssignee} />
        </div>
        <TextField name="dueDate" label="Due" type="date" />
      </div>
    </Form>
  );
}
