'use client';

import {
  taskPriorities,
  updateTaskSchema,
  type ProjectPermission,
  type StatusCategory,
  type TaskDetail,
} from '@saas/contracts';
import { useState, type ReactNode } from 'react';

import { ok } from '@/api/client';
import { useAction } from '@/api/use-action';
import { explain } from '@/lib/explain';
import { formatDay } from '@/lib/format';
import { PersonPicker } from '@/features/people/person-picker';
import { useLabels, useMilestones, useStatuses } from '@/features/projects/queries';
import { useOrg } from '@/features/org/org-context';
import { useServices } from '@/services';
import { Picker, type Option } from '@/ui/picker';
import { PersonName } from '@/ui/avatar';
import { Ago } from '@/ui/time';
import { isClosed, LabelChips, LabelDot, PriorityIcon, priorityNames, StatusIcon } from './bits';
import { useTaskCache } from './cache';
import { useEditTask, useMoveTask } from './queries';

export function TaskProperties({
  task,
  may,
}: {
  task: TaskDetail;
  may: (permission: ProjectPermission) => boolean;
}) {
  const statuses = useStatuses(task.projectId);
  const milestones = useMilestones(task.projectId);
  const edit = useEditTask(task.id);
  const move = useMoveTask();
  const fixed = !may('task.update');

  const statusOptions: Option[] = (statuses.data ?? [task.status]).map(({ id, name, category }) => ({
    value: id,
    label: name,
    mark: <StatusIcon category={category} />,
  }));
  const wanted = move.isPending ? move.variables.statusId : task.status.id;
  // The new one shows at once, before the server has answered.
  const status = statuses.data?.find(({ id }) => id === wanted) ?? task.status;
  const milestoneOptions: Option[] = [
    { value: 'none', label: 'No milestone' },
    ...(milestones.data ?? [])
      .filter(({ id, completedAt }) => completedAt === null || id === task.milestoneId)
      .map(({ id, name, dueDate }) => ({
        value: id,
        label: name,
        hint: dueDate ? formatDay(dueDate) : undefined,
      })),
  ];
  return (
    <div className="grid content-start gap-3">
      <Picker
        label="Status"
        look="status"
        className={statusLooks[status.category]}
        disabled={fixed}
        options={statusOptions}
        value={status.id}
        onChange={(statusId) => {
          if (statusId !== task.status.id) move.mutate({ taskId: task.id, statusId });
        }}
      >
        <span className="truncate">{status.name}</span>
      </Picker>
      <section className="rounded-lg border border-line">
        <h2 className="border-b border-line px-4 py-2.5 font-semibold">Details</h2>
        <dl className="grid gap-y-1 px-4 py-2.5 @lg:grid-cols-2 @lg:gap-x-4 @3xl:grid-cols-1">
          <Property name="Assignee">
            <PersonPicker
              label="Assignee"
              look="plain"
              disabled={!may('task.assign')}
              value={task.assignee}
              onChange={(assignee) => {
                edit.mutate({ change: { assigneeUserId: assignee?.userId ?? null }, look: { assignee } });
              }}
            />
          </Property>
          <Property name="Priority">
            <Picker
              label="Priority"
              look="plain"
              disabled={fixed}
              options={taskPriorities.toReversed().map((priority) => ({
                value: priority,
                label: priorityNames[priority],
                mark: <PriorityIcon priority={priority} />,
              }))}
              value={task.priority}
              onChange={(value) => {
                const priority = taskPriorities.find((name) => name === value);
                if (priority) edit.mutate({ change: { priority } });
              }}
            />
          </Property>
          <Property name="Labels">
            <TaskLabels task={task} fixed={fixed} />
          </Property>
          <Property name="Milestone">
            <Picker
              label="Milestone"
              look="plain"
              disabled={fixed}
              options={milestoneOptions}
              value={task.milestoneId ?? 'none'}
              onChange={(value) => {
                edit.mutate({ change: { milestoneId: value === 'none' ? null : value } });
              }}
            />
          </Property>
          <Property name="Due">
            <DayField
              label="Due"
              day={task.dueDate}
              fixed={fixed}
              warn={!isClosed(task.status.category)}
              onChange={(dueDate) => {
                edit.mutate({ change: { dueDate } });
              }}
            />
          </Property>
          <Property name="Start">
            <DayField
              label="Start"
              day={task.startDate}
              fixed={fixed}
              onChange={(startDate) => {
                edit.mutate({ change: { startDate } });
              }}
            />
          </Property>
          <Property name="Estimate">
            <EstimateField
              key={task.estimate}
              estimate={task.estimate}
              fixed={fixed}
              onChange={(estimate) => {
                edit.mutate({ change: { estimate } });
              }}
            />
          </Property>
          <Property name="Created by">
            <span className="flex min-h-8 items-center px-2">
              <PersonName person={task.createdBy} />
            </span>
          </Property>
        </dl>
      </section>
      <p className="px-1 text-[0.8125rem] text-ink-soft">
        Created <Ago at={task.createdAt} />, changed <Ago at={task.updatedAt} />
      </p>
    </div>
  );
}

/** As strong as a button, because it is what people change most. */
const statusLooks: Record<StatusCategory, string> = {
  backlog: 'bg-hover text-ink',
  todo: 'bg-hover text-ink',
  in_progress: 'bg-brand text-white',
  done: 'bg-good text-panel',
  cancelled: 'bg-hover text-ink-soft',
};

function Property({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[6rem_minmax(0,1fr)] items-start">
      <dt className="flex min-h-8 items-center text-ink-soft pointer-coarse:min-h-10">{name}</dt>
      <dd className="min-w-0">{children}</dd>
    </div>
  );
}

const quietInput =
  'h-8 w-full rounded-md border border-transparent bg-transparent px-2 not-disabled:hover:bg-hover disabled:opacity-100 pointer-coarse:h-10 pointer-coarse:text-base';

interface DayFieldProps {
  label: string;
  day: string | null;
  fixed: boolean;
  warn?: boolean;
  onChange: (day: string | null) => void;
}

function DayField({ label, day, fixed, onChange }: DayFieldProps) {
  if (fixed) return <span className="flex min-h-8 items-center px-2">{day ? formatDay(day) : 'None'}</span>;
  return (
    <input
      type="date"
      aria-label={label}
      className={quietInput}
      // Not controlled: while someone types a year, the field reports dates that they do not mean yet.
      key={day}
      defaultValue={day ?? ''}
      onBlur={({ target }) => {
        const next = target.value === '' ? null : target.value;
        if (target.validity.valid && next !== day) onChange(next);
      }}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
      }}
    />
  );
}

function EstimateField({
  estimate,
  fixed,
  onChange,
}: {
  estimate: number | null;
  fixed: boolean;
  onChange: (estimate: number | null) => void;
}) {
  const { toasts } = useServices();
  const [text, setText] = useState(estimate === null ? '' : String(estimate));
  if (fixed) return <span className="flex min-h-8 items-center px-2">{estimate ?? 'None'}</span>;
  const save = () => {
    const value = text.trim() === '' ? null : Number(text.replace(',', '.'));
    if (value === estimate) return;
    const result = updateTaskSchema.shape.estimate.safeParse(value, { error: explain });
    if (result.success) onChange(value);
    else toasts.bad(`Estimate: ${result.error.issues[0]?.message ?? 'Enter a number'}`);
  };
  return (
    <input
      aria-label="Estimate"
      inputMode="decimal"
      placeholder="None"
      className={`${quietInput} placeholder:text-ink-soft`}
      value={text}
      onChange={({ target }) => {
        setText(target.value);
      }}
      onBlur={save}
      onKeyDown={(event) => {
        if (event.key === 'Enter') event.currentTarget.blur();
      }}
    />
  );
}

function TaskLabels({ task, fixed }: { task: TaskDetail; fixed: boolean }) {
  const { orgId, keys } = useOrg();
  const labels = useLabels();
  const { confirm, show } = useTaskCache();
  const toggle = useAction({
    run: async (api, { labelId, on }: { labelId: string; on: boolean }) => {
      const params = { path: { orgId, taskId: task.id, labelId } };
      if (on) return await ok(api.PUT('/v1/orgs/{orgId}/tasks/{taskId}/labels/{labelId}', { params }));
      await ok(api.DELETE('/v1/orgs/{orgId}/tasks/{taskId}/labels/{labelId}', { params }));
      return null;
    },
    stale: [keys.task(task.id).detail, keys.project(task.projectId).board],
    onDone: (changed) => {
      if (changed) confirm(changed);
    },
  });
  return (
    <Picker
      label="Labels"
      look="plain"
      multiple
      searchable
      disabled={fixed}
      options={(labels.data ?? []).map(({ id, name, color }) => ({
        value: id,
        label: name,
        mark: <LabelDot color={color} />,
      }))}
      value={task.labelIds}
      onChange={(ids) => {
        show({ ...task, labelIds: ids });
        for (const labelId of ids) if (!task.labelIds.includes(labelId)) toggle.mutate({ labelId, on: true });
        for (const labelId of task.labelIds)
          if (!ids.includes(labelId)) toggle.mutate({ labelId, on: false });
      }}
    >
      {task.labelIds.length === 0 ? (
        <span className="text-ink-soft">None</span>
      ) : (
        <span className="flex min-w-0 flex-wrap gap-1">
          <LabelChips ids={task.labelIds} labels={labels.data} />
        </span>
      )}
    </Picker>
  );
}
