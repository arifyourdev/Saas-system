'use client';

import { setLabelSchema, type Label } from '@saas/contracts';
import { Pencil, Plus, Trash2 } from 'lucide-react';

import { ok } from '@/api/client';
import { useAction } from '@/api/use-action';
import { Button, IconButton } from '@/ui/button';
import { Confirm, Dialog, useOpen } from '@/ui/dialog';
import { controlClass, FieldFrame, TextField } from '@/ui/field';
import { Form } from '@/ui/form';
import { Empty, Loaded } from '@/ui/loaded';
import { Row, Rows, Section } from '@/ui/page';
import { Title } from '@/ui/title';
import { Field } from '@base-ui/react/field';
import { useOrg } from '../org/org-context';
import { useLabels } from '../projects/queries';
import { LabelDot } from '../tasks/bits';

/** New ones take turns, so that a few labels made in a hurry can still be told apart. */
const colors = ['#2563eb', '#16a34a', '#d97706', '#dc2626', '#9333ea', '#0891b2', '#db2777', '#4b5563'];

export function LabelsPage() {
  const { can } = useOrg();
  const labels = useLabels();
  const creating = useOpen();
  const mayManage = can('label.manage');
  const create = mayManage ? (
    <Button look="primary" onClick={creating.show}>
      <Plus aria-hidden />
      New label
    </Button>
  ) : null;
  return (
    <>
      <Title text="Labels" />
      <Section
        title="Labels"
        description="Shared by all projects, to find tasks of one kind everywhere."
        actions={create}
      >
        <Loaded query={labels}>
          {(list) =>
            list.length === 0 ? (
              <Empty title="No labels yet" action={create}>
                For example Bug, Design or Customer request.
              </Empty>
            ) : (
              <Rows label="Labels">
                {list.map((label) => (
                  <LabelRow key={label.id} label={label} mayManage={mayManage} />
                ))}
              </Rows>
            )
          }
        </Loaded>
      </Section>
      <LabelDialog {...creating} color={colors[(labels.data?.length ?? 0) % colors.length]} />
    </>
  );
}

function LabelRow({ label, mayManage }: { label: Label; mayManage: boolean }) {
  const { orgId, keys } = useOrg();
  const editing = useOpen();
  const removing = useOpen();
  const remove = useAction({
    run: (api) =>
      ok(api.DELETE('/v1/orgs/{orgId}/labels/{labelId}', { params: { path: { orgId, labelId: label.id } } })),
    stale: [keys.labels, keys.tasks, keys.anyTask, keys.anyProject],
    onDone: removing.close,
  });
  return (
    <Row>
      <LabelDot color={label.color} />
      <span className="min-w-0 flex-1 truncate font-medium">{label.name}</span>
      {mayManage ? (
        <span className="flex">
          <IconButton label={`Edit ${label.name}`} onClick={editing.show}>
            <Pencil />
          </IconButton>
          <IconButton label={`Delete ${label.name}`} onClick={removing.show}>
            <Trash2 />
          </IconButton>
          <LabelDialog {...editing} label={label} color={label.color} />
          <Confirm
            {...removing}
            title={`Delete ${label.name}?`}
            confirmLabel="Delete label"
            danger
            pending={remove.isPending}
            onConfirm={() => {
              remove.mutate();
            }}
          >
            <p>It disappears from every task that has it. The tasks stay.</p>
          </Confirm>
        </span>
      ) : null}
    </Row>
  );
}

interface LabelDialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  label?: Label;
  color: string | undefined;
}

function LabelDialog({ open, onOpenChange, label, color }: LabelDialogProps) {
  const { orgId, keys } = useOrg();
  const save = useAction({
    run: (api, body: { name: string; color: string }) =>
      label
        ? ok(
            api.PUT('/v1/orgs/{orgId}/labels/{labelId}', {
              params: { path: { orgId, labelId: label.id } },
              body,
            }),
          )
        : ok(api.POST('/v1/orgs/{orgId}/labels', { params: { path: { orgId } }, body })),
    stale: [keys.labels],
    onDone: () => {
      onOpenChange(false);
    },
    quiet: true,
  });
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={label ? 'Edit label' : 'New label'}>
      <Form schema={setLabelSchema} submitLabel={label ? 'Save' : 'Create label'} submit={save.mutateAsync}>
        <TextField name="name" label="Name" autoFocus autoComplete="off" defaultValue={label?.name} />
        <FieldFrame name="color" label="Color">
          <Field.Control
            type="color"
            defaultValue={color}
            className={`${controlClass} h-9 max-w-24 cursor-pointer px-1`}
          />
        </FieldFrame>
      </Form>
    </Dialog>
  );
}
