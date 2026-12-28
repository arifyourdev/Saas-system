'use client';

import { Dialog } from '@base-ui/react/dialog';
import { Maximize2, X } from 'lucide-react';

import { buttonClass, IconButton } from '@/ui/button';
import Link from 'next/link';
import { useOrg } from '../org/org-context';
import { useOpenTask } from './use-filters';
import { TaskView } from './task-view';

/** A task beside the list or board it was opened from. The rest of the page can still be used. */
export function TaskPanel() {
  const { orgId } = useOrg();
  const { taskId, close } = useOpenTask();
  return (
    <Dialog.Root
      open={taskId !== null}
      modal={false}
      onOpenChange={(open, { reason }) => {
        // Clicking another card opens that one, and dragging one must not close this.
        if (!open && reason !== 'outside-press' && reason !== 'focus-out') close();
      }}
    >
      <Dialog.Portal>
        <Dialog.Popup
          aria-label="Task"
          className="fixed top-bar right-0 bottom-0 z-30 w-full max-w-2xl overflow-y-auto border-l border-line bg-page p-4 shadow-float transition-transform duration-150 outline-none data-ending-style:translate-x-full data-starting-style:translate-x-full sm:p-6"
        >
          {taskId ? (
            <TaskView
              key={taskId}
              taskId={taskId}
              heading="h2"
              onGone={close}
              controls={
                <>
                  <Link
                    href={`/orgs/${orgId}/tasks/${taskId}`}
                    aria-label="Open as a page"
                    title="Open as a page"
                    className={buttonClass({ look: 'quiet', size: 'icon' })}
                  >
                    <Maximize2 aria-hidden />
                  </Link>
                  <Dialog.Close
                    render={
                      <IconButton label="Close">
                        <X />
                      </IconButton>
                    }
                  />
                </>
              }
            />
          ) : null}
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
