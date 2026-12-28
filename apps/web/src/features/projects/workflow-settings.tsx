'use client';

import {
  setStatusSchema,
  statusCategories,
  type SetStatus,
  type StatusCategory,
  type WorkflowStatus,
} from '@saas/contracts';
import { ArrowDown, ArrowUp, Pencil, Plus, Trash2 } from 'lucide-react';
import { useState } from 'react';

import { ok } from '@/api/client';
import { isProblem } from '@/api/problem';
import { useAction } from '@/api/use-action';
import { Button, IconButton } from '@/ui/button';
import { Confirm, Dialog, useOpen } from '@/ui/dialog';
import { TextField } from '@/ui/field';
import { asNumber, Form } from '@/ui/form';
import { Loaded } from '@/ui/loaded';
import { Row, Rows, Section } from '@/ui/page';
import { Picker, PickerField } from '@/ui/picker';
import { useOrg } from '../org/org-context';
import { categoryNames, StatusIcon } from '../tasks/bits';
import { useStatuses } from './queries';

const categoryHints: Record<StatusCategory, string> = {
  backlog: 'Ideas, not planned yet',
  todo: 'Planned, not started',
  in_progress: 'Someone is working on it',
  done: 'Finished. The task counts as closed',
  cancelled: 'Will not be done. The task counts as closed',
};

export function WorkflowSettings({ projectId, mayManage }: { projectId: string; mayManage: boolean }) {
  const { orgId, keys } = useOrg();
  const statuses = useStatuses(projectId);
  const creating = useOpen();
  const project = keys.project(projectId);
  const order = useAction({
    run: (api, statusIds: string[]) =>
      ok(
        api.PUT('/v1/orgs/{orgId}/projects/{projectId}/status-order', {
          params: { path: { orgId, projectId } },
          body: { statusIds },
        }),
      ),
    stale: [project.statuses, project.board],
  });
  return (
    <Section
      title="Workflow"
      description="The columns of the board, from left to right. New tasks start in the first one."
      actions={
        mayManage ? (
          <Button size="sm" onClick={creating.show}>
            <Plus aria-hidden />
            Add status
          </Button>
        ) : null
      }
    >
      <Loaded query={statuses}>
        {(list) => (
          <Rows label="Statuses">
            {list.map((status, index) => (
              <StatusRow
                key={status.id}
                status={status}
                others={list.filter(({ id }) => id !== status.id)}
                projectId={projectId}
                mayManage={mayManage}
                busy={order.isPending}
                onMove={(step) => {
                  const ids = list.map(({ id }) => id);
                  order.mutate(ids.toSpliced(index, 1).toSpliced(index + step, 0, status.id));
                }}
                first={index === 0}
                last={index === list.length - 1}
              />
            ))}
          </Rows>
        )}
      </Loaded>
      <StatusDialog {...creating} projectId={projectId} />
    </Section>
  );
}

interface StatusRowProps {
  status: WorkflowStatus;
  others: WorkflowStatus[];
  projectId: string;
  mayManage: boolean;
  busy: boolean;
  first: boolean;
  last: boolean;
  onMove: (step: -1 | 1) => void;
}

function StatusRow({ status, others, projectId, mayManage, busy, first, last, onMove }: StatusRowProps) {
  const editing = useOpen();
  const removing = useOpen();
  const { name, category, wipLimit } = status;
  return (
    <Row>
      <StatusIcon category={category} />
      <span className="min-w-0 flex-1 basis-32 truncate font-medium">{name}</span>
      <span className="text-ink-soft">
        {categoryNames[category]}
        {wipLimit === null ? '' : `, at most ${wipLimit}`}
      </span>
      {mayManage ? (
        <span className="flex">
          <IconButton
            label={`Move ${name} up`}
            disabled={first || busy}
            onClick={() => {
              onMove(-1);
            }}
          >
            <ArrowUp />
          </IconButton>
          <IconButton
            label={`Move ${name} down`}
            disabled={last || busy}
            onClick={() => {
              onMove(1);
            }}
          >
            <ArrowDown />
          </IconButton>
          <IconButton label={`Edit ${name}`} onClick={editing.show}>
            <Pencil />
          </IconButton>
          <IconButton label={`Delete ${name}`} onClick={removing.show}>
            <Trash2 />
          </IconButton>
        </span>
      ) : null}
      <StatusDialog {...editing} projectId={projectId} status={status} />
      <RemoveStatus {...removing} projectId={projectId} status={status} others={others} />
    </Row>
  );
}

interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  projectId: string;
}

function StatusDialog({ open, onOpenChange, projectId, status }: DialogProps & { status?: WorkflowStatus }) {
  const { orgId, keys } = useOrg();
  const [category, setCategory] = useState<StatusCategory>(status?.category ?? 'in_progress');
  const project = keys.project(projectId);
  const save = useAction({
    run: (api, body: SetStatus) =>
      status
        ? ok(
            api.PUT('/v1/orgs/{orgId}/projects/{projectId}/statuses/{statusId}', {
              params: { path: { orgId, projectId, statusId: status.id } },
              body,
            }),
          )
        : ok(
            api.POST('/v1/orgs/{orgId}/projects/{projectId}/statuses', {
              params: { path: { orgId, projectId } },
              body,
            }),
          ),
    stale: [project.all, keys.tasks],
    onDone: () => {
      onOpenChange(false);
    },
    quiet: true,
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={status ? 'Edit status' : 'New status'}>
      <Form
        schema={setStatusSchema}
        prepare={({ name, wipLimit }) => ({ name, category, wipLimit: asNumber(wipLimit) })}
        submitLabel={status ? 'Save' : 'Add status'}
        submit={save.mutateAsync}
      >
        <TextField name="name" label="Name" autoFocus defaultValue={status?.name} placeholder="In review" />
        <PickerField
          name="category"
          label="What it means"
          hint="Tells the system when a task is finished, whatever you call the status."
          options={statusCategories.map((value) => ({
            value,
            label: categoryNames[value],
            hint: categoryHints[value],
            mark: <StatusIcon category={value} />,
          }))}
          value={category}
          onChange={(value) => {
            setCategory(statusCategories.find((one) => one === value) ?? category);
          }}
        />
        <TextField
          name="wipLimit"
          label="Limit"
          inputMode="numeric"
          defaultValue={status?.wipLimit?.toString()}
          hint="How many tasks your team wants here at most. The board shows when there are more. Leave it empty for no limit."
        />
      </Form>
    </Dialog>
  );
}

function RemoveStatus({
  open,
  onOpenChange,
  projectId,
  status,
  others,
}: DialogProps & { status: WorkflowStatus; others: WorkflowStatus[] }) {
  const { orgId, keys } = useOrg();
  const [moveTo, setMoveTo] = useState<string | null>(null);
  const project = keys.project(projectId);
  const remove = useAction({
    run: (api) =>
      ok(
        api.DELETE('/v1/orgs/{orgId}/projects/{projectId}/statuses/{statusId}', {
          params: { path: { orgId, projectId, statusId: status.id }, query: { moveTo: moveTo ?? undefined } },
        }),
      ),
    stale: [project.all, keys.tasks],
    onDone: () => {
      onOpenChange(false);
    },
  });
  return (
    <Confirm
      open={open}
      onOpenChange={onOpenChange}
      title={`Delete ${status.name}?`}
      confirmLabel="Delete status"
      danger
      pending={remove.isPending}
      onConfirm={() => {
        remove.mutate();
      }}
    >
      <p>Tasks that are in it move to another status:</p>
      <Picker
        label="Move its tasks to"
        placeholder="Choose, if it has tasks"
        options={others.map(({ id, name, category }) => ({
          value: id,
          label: name,
          mark: <StatusIcon category={category} />,
        }))}
        value={moveTo}
        onChange={setMoveTo}
      />
      {isProblem(remove.error, 'rule_violated') && moveTo === null ? (
        <p className="text-bad">It still has tasks. Choose where they go.</p>
      ) : null}
    </Confirm>
  );
}
