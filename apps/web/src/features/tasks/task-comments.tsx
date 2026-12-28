'use client';

import type { Comment, ProjectPermission, WriteComment } from '@saas/contracts';
import { MoreHorizontal, Pencil, Trash2 } from 'lucide-react';
import { useState } from 'react';

import { ifVersion, ok } from '@/api/client';
import { useAction } from '@/api/use-action';
import { useList } from '@/api/use-list';
import { useDraft } from '@/lib/drafts';
import { Avatar } from '@/ui/avatar';
import { Button, IconButton } from '@/ui/button';
import { Confirm, useOpen } from '@/ui/dialog';
import { Markdown } from '@/ui/lazy-markdown';
import { Loaded, More, Skeleton } from '@/ui/loaded';
import { Menu, MenuItem } from '@/ui/menu';
import { Ago } from '@/ui/time';
import { useOrg } from '../org/org-context';
import { CommentForm } from './comment-form';

export function TaskComments({
  taskId,
  may,
}: {
  taskId: string;
  may: (permission: ProjectPermission) => boolean;
}) {
  const { orgId, me, keys } = useOrg();
  const [draft, setDraft] = useDraft(`comment ${taskId}`);
  const [sent, setSent] = useState(0);
  const path = { orgId, taskId };
  const queryKey = keys.task(taskId).comments;
  const comments = useList(queryKey, (api, cursor) =>
    ok(
      api.GET('/v1/orgs/{orgId}/tasks/{taskId}/comments', { params: { path, query: { cursor, limit: 50 } } }),
    ),
  );
  const add = useAction({
    run: (api, body: WriteComment) =>
      ok(api.POST('/v1/orgs/{orgId}/tasks/{taskId}/comments', { params: { path }, body })),
    stale: [queryKey, keys.task(taskId).detail],
    onDone: () => {
      setDraft(null);
      setSent((count) => count + 1);
    },
  });
  return (
    <div className="grid gap-5">
      <Loaded query={comments} skeleton={<Skeleton rows={2} className="h-16" />}>
        {(list) =>
          list.length === 0 ? (
            <p className="text-ink-soft">No comments yet.</p>
          ) : (
            <ol className="grid gap-5">
              {list.map((comment) => (
                <Entry
                  key={comment.id}
                  comment={comment}
                  taskId={taskId}
                  mayEdit={comment.author.userId === me.userId && may('comment.create')}
                  mayRemove={
                    comment.author.userId === me.userId ? may('comment.create') : may('comment.moderate')
                  }
                />
              ))}
            </ol>
          )
        }
      </Loaded>
      <More query={comments} label="Show later comments" />
      {may('comment.create') ? (
        <CommentForm
          key={sent}
          label="New comment"
          text={draft}
          onText={setDraft}
          submitLabel="Comment"
          pending={add.isPending}
          onSubmit={(body, mentionedUserIds) => {
            add.mutate({ body, mentionedUserIds });
          }}
        />
      ) : null}
    </div>
  );
}

interface EntryProps {
  comment: Comment;
  taskId: string;
  mayEdit: boolean;
  mayRemove: boolean;
}

function Entry({ comment, taskId, mayEdit, mayRemove }: EntryProps) {
  const { orgId, keys } = useOrg();
  const [text, setText] = useState<string | null>(null);
  const removing = useOpen();
  const { author, body, createdAt, editedAt, version, mentions } = comment;
  const path = { orgId, taskId, commentId: comment.id };
  const stale = [keys.task(taskId).comments];
  const edit = useAction({
    run: (api, body: WriteComment) =>
      ok(
        api.PATCH('/v1/orgs/{orgId}/tasks/{taskId}/comments/{commentId}', {
          params: { path, header: ifVersion(version) },
          body,
        }),
      ),
    stale,
    onDone: () => {
      setText(null);
    },
  });
  const remove = useAction({
    run: (api) =>
      ok(api.DELETE('/v1/orgs/{orgId}/tasks/{taskId}/comments/{commentId}', { params: { path } })),
    stale,
    onDone: removing.close,
  });
  return (
    <li className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-3">
      <Avatar person={author} size="md" />
      <div className="grid gap-1">
        <div className="flex min-h-7 items-center gap-2">
          <span className="truncate font-medium">{author.displayName}</span>
          <span className="text-[0.8125rem] text-ink-soft">
            <Ago at={createdAt} />
            {editedAt ? ', edited' : null}
          </span>
          {mayEdit || mayRemove ? (
            <span className="ml-auto">
              <Menu
                trigger={
                  <IconButton label={`Actions for the comment of ${author.displayName}`}>
                    <MoreHorizontal />
                  </IconButton>
                }
              >
                {mayEdit ? (
                  <MenuItem
                    onClick={() => {
                      setText(body);
                    }}
                  >
                    <Pencil aria-hidden />
                    Edit
                  </MenuItem>
                ) : null}
                {mayRemove ? (
                  <MenuItem danger onClick={removing.show}>
                    <Trash2 aria-hidden />
                    Delete
                  </MenuItem>
                ) : null}
              </Menu>
            </span>
          ) : null}
        </div>
        {text === null ? (
          <Markdown text={body} />
        ) : (
          <CommentForm
            label="Edit comment"
            text={text}
            onText={(next) => {
              setText(next ?? '');
            }}
            mentioned={mentions}
            submitLabel="Save"
            autoFocus
            pending={edit.isPending}
            onSubmit={(body, mentionedUserIds) => {
              edit.mutate({ body, mentionedUserIds });
            }}
            actions={
              <Button
                size="sm"
                onClick={() => {
                  setText(null);
                }}
              >
                Cancel
              </Button>
            }
          />
        )}
      </div>
      <Confirm
        {...removing}
        title="Delete this comment?"
        confirmLabel="Delete comment"
        danger
        pending={remove.isPending}
        onConfirm={() => {
          remove.mutate();
        }}
      >
        <p>It will be gone for everyone. This cannot be undone.</p>
      </Confirm>
    </li>
  );
}
