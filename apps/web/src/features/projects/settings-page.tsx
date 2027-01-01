'use client';

import { projectStatuses, updateProjectSchema, type Project, type UpdateProject } from '@saas/contracts';
import { useRouter } from 'next/navigation';
import { useState } from 'react';

import { ifVersion, ok } from '@/api/client';
import { useAction } from '@/api/use-action';
import { formatNumber } from '@/lib/format';
import { Button } from '@/ui/button';
import { Confirm, useOpen } from '@/ui/dialog';
import { TextAreaField, TextField } from '@/ui/field';
import { Form, orNull } from '@/ui/form';
import { Panel, Section } from '@/ui/page';
import { PickerField } from '@/ui/picker';
import { useOrg } from '../org/org-context';
import { PersonPicker } from '../people/person-picker';
import { useProjectState } from './project-shell';
import { useProject } from './queries';
import { projectStatusLook, visibilityNames } from './project-status';
import { WorkflowSettings } from './workflow-settings';

export function ProjectSettingsPage() {
  const { project, may } = useProjectState();
  return (
    <div className="grid max-w-3xl gap-10 p-4 sm:p-6">
      <Section title="General">
        {/* Starts over when someone else changed the project, so that saving cannot undo what they did. */}
        <General key={project.version} fixed={!may('project.update')} />
      </Section>
      <WorkflowSettings projectId={project.id} mayManage={may('workflow.manage')} />
      {may('project.update') || may('project.delete') ? <Ending /> : null}
    </div>
  );
}

function General({ fixed }: { fixed: boolean }) {
  const { orgId, keys } = useOrg();
  const { project } = useProjectState();
  const [status, setStatus] = useState(project.status);
  const [visibility, setVisibility] = useState(project.visibility);
  const [lead, setLead] = useState(project.lead);
  const save = useAction({
    run: (api, body: UpdateProject) =>
      ok(
        api.PATCH('/v1/orgs/{orgId}/projects/{projectId}', {
          params: { path: { orgId, projectId: project.id }, header: ifVersion(project.version) },
          body,
        }),
      ),
    stale: [keys.project(project.id).detail, keys.projects],
    done: 'Saved',
    quiet: true,
  });
  if (fixed) {
    return (
      <Panel>
        <dl className="grid grid-cols-[8rem_minmax(0,1fr)] gap-y-2 [&_dt]:text-ink-soft">
          <dt>Key</dt>
          <dd className="font-mono">{project.key}</dd>
          <dt>Visibility</dt>
          <dd>{visibilityNames[project.visibility]}</dd>
          <dt>Lead</dt>
          <dd>{project.lead?.displayName ?? 'Nobody'}</dd>
          <dt>Description</dt>
          <dd className="whitespace-pre-wrap">{project.description || 'None'}</dd>
        </dl>
      </Panel>
    );
  }
  return (
    <Panel>
      <Form
        schema={updateProjectSchema.required({ name: true })}
        prepare={({ name, description, startDate, dueDate }) => ({
          name,
          description,
          startDate: orNull(startDate),
          dueDate: orNull(dueDate),
          status,
          visibility,
          leadUserId: lead?.userId ?? null,
        })}
        submitLabel="Save"
        submit={save.mutateAsync}
      >
        <TextField
          name="name"
          label="Name"
          defaultValue={project.name}
          hint={`Tasks start with ${project.key}. That cannot be changed, because people quote it.`}
        />
        <TextAreaField name="description" label="Description" rows={4} defaultValue={project.description} />
        <div className="grid gap-4 sm:grid-cols-2">
          <PickerField
            name="status"
            label="Status"
            options={projectStatuses.map((value) => ({ value, label: projectStatusLook[value].name }))}
            value={status}
            onChange={(value) => {
              setStatus(value as Project['status']);
            }}
          />
          <PickerField
            name="visibility"
            label="Who can see it"
            options={Object.entries(visibilityNames).map(([value, label]) => ({ value, label }))}
            value={visibility}
            onChange={(value) => {
              setVisibility(value as Project['visibility']);
            }}
          />
          <TextField name="startDate" label="Start" type="date" defaultValue={project.startDate ?? ''} />
          <TextField name="dueDate" label="Due" type="date" defaultValue={project.dueDate ?? ''} />
          <div className="grid content-start gap-1.5">
            <span aria-hidden className="font-medium">
              Lead
            </span>
            <PersonPicker label="Lead" value={lead} onChange={setLead} />
          </div>
        </div>
      </Form>
    </Panel>
  );
}

function Ending() {
  const { orgId, keys } = useOrg();
  const { project, may } = useProjectState();
  const router = useRouter();
  const removing = useOpen();
  const { refetch: countAgain } = useProject(project.id);
  const path = { orgId, projectId: project.id };
  const archive = useAction({
    run: (api) =>
      ok(
        api.PATCH('/v1/orgs/{orgId}/projects/{projectId}', {
          params: { path, header: ifVersion(project.version) },
          body: { archived: true },
        }),
      ),
    stale: [keys.project(project.id).detail, keys.projects],
    done: 'The project is archived',
  });
  const remove = useAction({
    run: (api) => ok(api.DELETE('/v1/orgs/{orgId}/projects/{projectId}', { params: { path } })),
    stale: [keys.projects, keys.tasks, keys.usage],
    done: `${project.name} is deleted`,
    onDone: () => {
      router.replace(`/orgs/${orgId}/projects`);
    },
  });
  const total = project.tasks.open + project.tasks.closed;
  return (
    <Section title="Archive or delete">
      <Panel className="grid gap-4">
        {may('project.update') && project.archivedAt === null ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="max-w-prose">
              Archiving keeps everything readable. Nobody can change it until it is restored.
            </p>
            <Button
              pending={archive.isPending}
              onClick={() => {
                archive.mutate();
              }}
            >
              Archive project
            </Button>
          </div>
        ) : null}
        {may('project.delete') ? (
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="max-w-prose">
              Deleting removes the project for everyone, with its tasks, comments and files.
            </p>
            <Button
              look="danger"
              onClick={() => {
                // Pages do not follow the number of tasks, and here it has to be right.
                void countAgain();
                removing.show();
              }}
            >
              Delete project
            </Button>
          </div>
        ) : null}
      </Panel>
      <Confirm
        {...removing}
        title={`Delete ${project.name}?`}
        confirmLabel="Delete project"
        danger
        pending={remove.isPending}
        onConfirm={() => {
          remove.mutate();
        }}
      >
        <p>
          {total === 0
            ? 'It has no tasks. '
            : `Its ${formatNumber(total)} ${total === 1 ? 'task' : 'tasks'} will be gone for everyone, with all comments and files. `}
          If you only want it out of the way, archive it instead.
        </p>
      </Confirm>
    </Section>
  );
}
