'use client';

import { Toast } from '@base-ui/react/toast';
import { clsx } from 'clsx';
import { CircleAlert, CircleCheck, X } from 'lucide-react';

import { useServices } from '@/services';
import { IconButton } from './button';

export function Toaster() {
  const { toasts } = useServices();
  return (
    <Toast.Provider toastManager={toasts.manager} timeout={5_000} limit={3}>
      <Toast.Portal>
        <Toast.Viewport
          // Not "Notifications", because that is a page of its own.
          aria-label="Messages"
          className="fixed right-4 bottom-4 z-60 flex w-[min(24rem,calc(100vw-2rem))] flex-col gap-2 outline-none"
        >
          <List />
        </Toast.Viewport>
      </Toast.Portal>
    </Toast.Provider>
  );
}

function List() {
  const { toasts } = Toast.useToastManager();
  return toasts.map((toast) => (
    <Toast.Root
      key={toast.id}
      toast={toast}
      swipeDirection={['right', 'down']}
      className="rounded-lg border border-line bg-raised shadow-float transition-[opacity,translate] duration-200 data-ending-style:opacity-0 data-limited:hidden data-starting-style:translate-y-3 data-starting-style:opacity-0"
    >
      <Toast.Content className="flex items-start gap-2.5 py-2 pr-1.5 pl-3">
        {toast.type === 'bad' ? (
          <CircleAlert aria-hidden className="mt-1.5 size-4 shrink-0 text-bad" />
        ) : (
          <CircleCheck aria-hidden className="mt-1.5 size-4 shrink-0 text-good" />
        )}
        <Toast.Title className={clsx('min-w-0 flex-1 py-1 text-pretty')} />
        <Toast.Close
          render={
            <IconButton label="Dismiss">
              <X />
            </IconButton>
          }
        />
      </Toast.Content>
    </Toast.Root>
  ));
}
