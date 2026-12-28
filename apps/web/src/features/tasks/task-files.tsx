'use client';

import { createAttachmentSchema, type Attachment, type TaskDetail } from '@saas/contracts';
import { useQueryClient } from '@tanstack/react-query';
import { Download, Paperclip, Trash2 } from 'lucide-react';
import { useRef, useState } from 'react';

import { ok } from '@/api/client';
import { ApiError, describeError, NoAnswer } from '@/api/problem';
import { useAction } from '@/api/use-action';
import { useList } from '@/api/use-list';
import { explain } from '@/lib/explain';
import { formatBytes } from '@/lib/format';
import { useServices } from '@/services';
import { Badge } from '@/ui/badge';
import { Button, IconButton } from '@/ui/button';
import { Confirm, useOpen } from '@/ui/dialog';
import { More } from '@/ui/loaded';
import { Notice } from '@/ui/notice';
import { Ago } from '@/ui/time';
import { useOrg } from '../org/org-context';
import { sendFile } from './upload';

interface Sending {
  id: string;
  name: string;
  part: number;
}

export function TaskFiles({
  task,
  mayAdd,
  mayModerate,
}: {
  task: TaskDetail;
  mayAdd: boolean;
  mayModerate: boolean;
}) {
  const { api, toasts } = useServices();
  const queryClient = useQueryClient();
  const { orgId, me, keys } = useOrg();
  const input = useRef<HTMLInputElement>(null);
  const [sending, setSending] = useState<Sending[]>([]);
  const [over, setOver] = useState(false);
  const path = { orgId, taskId: task.id };
  const queryKey = keys.task(task.id).files;
  const files = useList(queryKey, (api, cursor) =>
    ok(
      api.GET('/v1/orgs/{orgId}/tasks/{taskId}/attachments', {
        params: { path, query: { cursor, limit: 50 } },
      }),
    ),
  );

  const add = async (file: File) => {
    const checked = createAttachmentSchema.safeParse(
      { fileName: file.name, contentType: file.type || undefined, sizeBytes: file.size },
      { error: explain },
    );
    if (!checked.success) {
      const [issue] = checked.error.issues;
      const why =
        issue?.path[0] === 'sizeBytes'
          ? file.size === 0
            ? 'The file is empty'
            : 'Files can have up to 100 MB'
          : issue?.message;
      toasts.bad(`${file.name}: ${why ?? 'This file cannot be added'}`);
      return;
    }
    const id = crypto.randomUUID();
    setSending((all) => [...all, { id, name: file.name, part: 0 }]);
    try {
      const { attachment, upload } = await ok(
        api.POST('/v1/orgs/{orgId}/tasks/{taskId}/attachments', { params: { path }, body: checked.data }),
      );
      await sendFile(upload, file, (part) => {
        setSending((all) => all.map((one) => (one.id === id ? { ...one, part } : one)));
      });
      await ok(
        api.POST('/v1/orgs/{orgId}/tasks/{taskId}/attachments/{attachmentId}/complete', {
          params: { path: { ...path, attachmentId: attachment.id } },
        }),
      );
    } catch (error) {
      const known = error instanceof ApiError || error instanceof NoAnswer;
      toasts.bad(`${file.name}: ${known ? describeError(error) : 'The upload failed. Try again.'}`);
    } finally {
      setSending((all) => all.filter((one) => one.id !== id));
      void queryClient.invalidateQueries({ queryKey });
    }
  };
  const addAll = (list: FileList | null) => {
    for (const file of list ?? []) void add(file);
  };

  const list = files.data ?? [];
  if (!mayAdd && list.length === 0) return null;
  return (
    <section
      className="relative grid gap-2"
      onDragOver={(event) => {
        if (!mayAdd || !event.dataTransfer.types.includes('Files')) return;
        event.preventDefault();
        setOver(true);
      }}
      onDragLeave={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget as Node | null)) setOver(false);
      }}
      onDrop={(event) => {
        if (!mayAdd) return;
        event.preventDefault();
        setOver(false);
        addAll(event.dataTransfer.files);
      }}
    >
      <h2 className="font-semibold">Files</h2>
      {files.error && !files.data ? <Notice tone="bad">{describeError(files.error)}</Notice> : null}
      {list.length + sending.length > 0 ? (
        <ul className="divide-y divide-line rounded-md border border-line">
          {list.map((file) => (
            <File
              key={file.id}
              file={file}
              taskId={task.id}
              mayRemove={mayModerate || file.uploadedBy.userId === me.userId}
            />
          ))}
          {sending.map(({ id, name, part }) => (
            <li key={id} className="flex min-h-10 items-center gap-3 px-3">
              <span className="min-w-0 flex-1 truncate">{name}</span>
              <progress
                value={part}
                max={1}
                aria-label={`Sending ${name}`}
                className="h-1.5 w-28 accent-brand"
              />
            </li>
          ))}
        </ul>
      ) : null}
      <More query={files} />
      {mayAdd ? (
        <div>
          <input
            ref={input}
            type="file"
            multiple
            hidden
            onChange={({ target }) => {
              addAll(target.files);
              // Choosing the same file again must count as a change.
              target.value = '';
            }}
          />
          <Button size="sm" look="quiet" className="-ml-2.5" onClick={() => input.current?.click()}>
            <Paperclip aria-hidden />
            Add files
          </Button>
          <span className="ml-2 hidden text-ink-soft sm:inline">or drop them here, up to 100 MB each</span>
        </div>
      ) : null}
      {over ? (
        <div className="pointer-events-none absolute -inset-2 grid place-items-center rounded-lg border-2 border-dashed border-brand-ink bg-brand-wash/90 font-medium text-brand-ink">
          Drop to add
        </div>
      ) : null}
    </section>
  );
}

const states: Record<Attachment['scanStatus'], { tone: 'neutral' | 'bad' | 'warn'; text: string } | null> = {
  clean: null,
  pending: { tone: 'neutral', text: 'Checking for viruses' },
  infected: { tone: 'bad', text: 'Refused, may contain a virus' },
  failed: { tone: 'warn', text: 'Could not be checked' },
};

function File({ file, taskId, mayRemove }: { file: Attachment; taskId: string; mayRemove: boolean }) {
  const { orgId, keys } = useOrg();
  const removing = useOpen();
  const path = { orgId, taskId, attachmentId: file.id };
  const download = useAction({
    run: (api) =>
      ok(
        api.GET('/v1/orgs/{orgId}/tasks/{taskId}/attachments/{attachmentId}/download', { params: { path } }),
      ),
    onDone: ({ url }) => {
      // The storage says that it is a download, so this page stays.
      window.location.assign(url);
    },
  });
  const remove = useAction({
    run: (api) =>
      ok(api.DELETE('/v1/orgs/{orgId}/tasks/{taskId}/attachments/{attachmentId}', { params: { path } })),
    stale: [keys.task(taskId).files, keys.task(taskId).activity, keys.usage],
    onDone: removing.close,
  });
  const state = states[file.scanStatus];
  return (
    <li className="flex min-h-10 flex-wrap items-center gap-x-3 gap-y-1 py-1 pr-1 pl-3">
      <span className="min-w-0 flex-1 basis-40 truncate" title={file.fileName}>
        {file.fileName}
      </span>
      {state ? <Badge tone={state.tone}>{state.text}</Badge> : null}
      <span className="text-[0.8125rem] whitespace-nowrap text-ink-soft">
        {formatBytes(file.sizeBytes)} · {file.uploadedBy.displayName} · <Ago at={file.createdAt} />
      </span>
      <span className="flex">
        {file.scanStatus === 'clean' ? (
          <IconButton
            label={`Download ${file.fileName}`}
            pending={download.isPending}
            onClick={() => {
              download.mutate();
            }}
          >
            {download.isPending ? null : <Download />}
          </IconButton>
        ) : null}
        {mayRemove ? (
          <IconButton label={`Delete ${file.fileName}`} onClick={removing.show}>
            <Trash2 />
          </IconButton>
        ) : null}
      </span>
      <Confirm
        {...removing}
        title="Delete this file?"
        confirmLabel="Delete file"
        danger
        pending={remove.isPending}
        onConfirm={() => {
          remove.mutate();
        }}
      >
        <p>
          <strong className="wrap-anywhere">{file.fileName}</strong> will be gone for everyone. This cannot be
          undone.
        </p>
      </Confirm>
    </li>
  );
}
