'use client';

import { taskPriorities, type Person } from '@saas/contracts';

import { Button } from '@/ui/button';
import { TextAreaField, TextField } from '@/ui/field';
import { PickerField } from '@/ui/picker';
import { PersonPicker } from '../people/person-picker';
import { PriorityIcon, priorityNames } from '../tasks/bits';
import type { NewTask } from './changes';

type Edit = Partial<
  Pick<NewTask, 'title' | 'description' | 'priority' | 'assigneeUserId' | 'startDate' | 'dueDate'>
>;

interface TaskEditorProps {
  task: NewTask;
  assignee: Person | null;
  onChange: (edit: Edit, person?: Person | null) => void;
  onDone: () => void;
}

/** Changes a suggested task before it exists. Every key press counts at once, so there is nothing to save. */
export function TaskEditor({ task, assignee, onChange, onDone }: TaskEditorProps) {
  return (
    <div className="mx-3 my-1.5 grid gap-4 rounded-md border border-line bg-sunken p-3 sm:mx-4">
      <TextField
        name={`${task.ref}-title`}
        label="Title"
        autoFocus
        maxLength={300}
        value={task.title}
        onValueChange={(title) => {
          onChange({ title });
        }}
      />
      <TextAreaField
        name={`${task.ref}-description`}
        label="Description"
        rows={3}
        value={task.description}
        onValueChange={(description) => {
          onChange({ description });
        }}
      />
      <div className="grid gap-4 sm:grid-cols-2">
        <PickerField
          name={`${task.ref}-priority`}
          label="Priority"
          options={taskPriorities.toReversed().map((value) => ({
            value,
            label: priorityNames[value],
            mark: <PriorityIcon priority={value} />,
          }))}
          value={task.priority}
          onChange={(value) => {
            onChange({ priority: taskPriorities.find((one) => one === value) ?? 'none' });
          }}
        />
        <div className="grid content-start gap-1.5">
          <span aria-hidden className="font-medium">
            Assignee
          </span>
          <PersonPicker
            label="Assignee"
            value={assignee}
            onChange={(person) => {
              onChange({ assigneeUserId: person?.userId ?? null }, person);
            }}
          />
        </div>
        <TextField
          name={`${task.ref}-start`}
          label="Start"
          type="date"
          value={task.startDate ?? ''}
          onValueChange={(day) => {
            onChange({ startDate: day || null });
          }}
        />
        <TextField
          name={`${task.ref}-due`}
          label="Due"
          type="date"
          value={task.dueDate ?? ''}
          onValueChange={(day) => {
            onChange({ dueDate: day || null });
          }}
        />
      </div>
      <div>
        <Button size="sm" onClick={onDone}>
          Done
        </Button>
      </div>
    </div>
  );
}
