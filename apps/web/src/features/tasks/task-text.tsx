'use client';

import { updateTaskSchema, type TaskDetail } from '@saas/contracts';
import { Pencil } from 'lucide-react';
import { useState } from 'react';

import { useDraft } from '@/lib/drafts';
import { Button } from '@/ui/button';
import { TextAreaField } from '@/ui/field';
import { Markdown } from '@/ui/lazy-markdown';
import { useEditTask } from './queries';

export function TaskTitle({
  task,
  fixed,
  level = 'h1',
}: {
  task: TaskDetail;
  fixed: boolean;
  level?: 'h1' | 'h2';
}) {
  const edit = useEditTask(task.id);
  const [text, setText] = useState<string | null>(null);
  const Heading = level;
  const size = 'text-2xl leading-snug font-semibold tracking-tight wrap-anywhere';
  if (fixed) return <Heading className={size}>{task.title}</Heading>;
  const save = () => {
    const result = updateTaskSchema.shape.title.safeParse(text?.replaceAll(/\s+/g, ' '));
    // An empty title is a change of mind, not a wish.
    if (result.success && result.data !== undefined && result.data !== task.title) {
      edit.mutate({ change: { title: result.data } });
    }
    setText(null);
  };
  return (
    <Heading className={size}>
      <textarea
        aria-label="Title"
        rows={1}
        maxLength={300}
        className="-mx-2 -my-1 field-sizing-content w-[calc(100%+1rem)] resize-none rounded-md px-2 py-1 hover:bg-hover focus:bg-transparent"
        value={text ?? task.title}
        onChange={({ target }) => {
          setText(target.value);
        }}
        onBlur={() => {
          if (text !== null) save();
        }}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
            event.preventDefault();
            event.currentTarget.blur();
          }
          if (event.key === 'Escape' && text !== null) {
            // Only takes back the title, and leaves the panel open.
            event.stopPropagation();
            setText(null);
          }
        }}
      />
    </Heading>
  );
}

export function TaskDescription({ task, fixed }: { task: TaskDetail; fixed: boolean }) {
  const edit = useEditTask(task.id);
  const [draft, setDraft, hasDraft] = useDraft(`description ${task.id}`);
  const [editing, setEditing] = useState(false);
  if (fixed) {
    return task.description ? (
      <Markdown text={task.description} />
    ) : (
      <p className="text-ink-soft">No description.</p>
    );
  }
  if (!editing && !hasDraft) {
    return (
      <div className="grid justify-items-start gap-2">
        {task.description ? <Markdown text={task.description} className="w-full" /> : null}
        <Button
          size="sm"
          look="quiet"
          className="-ml-2.5"
          onClick={() => {
            setEditing(true);
          }}
        >
          <Pencil aria-hidden />
          {task.description ? 'Edit description' : 'Add a description'}
        </Button>
      </div>
    );
  }
  const text = hasDraft ? draft : task.description;
  const close = () => {
    setDraft(null);
    setEditing(false);
  };
  const save = () => {
    if (text === task.description) {
      close();
      return;
    }
    edit.mutate({ change: { description: text } }, { onSuccess: close });
  };
  return (
    <div className="grid gap-2">
      <TextAreaField
        name="description"
        label="Description"
        hideLabel
        autoFocus={editing}
        rows={8}
        maxLength={50_000}
        hint="Markdown works here: **bold**, lists, links and tables. Ctrl+Enter saves."
        value={text}
        onValueChange={setDraft}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) save();
        }}
      />
      <div className="flex gap-2">
        <Button size="sm" look="primary" pending={edit.isPending} onClick={save}>
          Save
        </Button>
        <Button size="sm" onClick={close}>
          Discard
        </Button>
      </div>
    </div>
  );
}
