'use client';

import { Dialog as Base } from '@base-ui/react/dialog';
import { X } from 'lucide-react';
import { useState, type ReactNode } from 'react';

import { Button, IconButton } from './button';

interface DialogProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: ReactNode;
  children: ReactNode;
  /** For forms with a lot in them. */
  wide?: boolean;
}

export function Dialog({ open, onOpenChange, title, description, children, wide = false }: DialogProps) {
  return (
    <Base.Root
      open={open}
      onOpenChange={(next) => {
        onOpenChange(next);
      }}
    >
      <Base.Portal>
        <Base.Backdrop className="fixed inset-0 z-40 bg-black/35 transition-opacity duration-150 data-ending-style:opacity-0 data-starting-style:opacity-0" />
        <Base.Viewport className="fixed inset-0 z-40 flex items-start justify-center overflow-y-auto p-4 sm:pt-[12vh]">
          <Base.Popup
            className={`${wide ? 'max-w-2xl' : 'max-w-md'} relative w-full rounded-lg border border-line bg-raised p-5 shadow-float transition-[opacity,scale] duration-150 outline-none data-ending-style:scale-98 data-ending-style:opacity-0 data-starting-style:scale-98 data-starting-style:opacity-0`}
          >
            <div className="mb-4 grid gap-1 pr-9">
              <Base.Title className="text-lg font-semibold">{title}</Base.Title>
              {description ? (
                <Base.Description className="text-pretty text-ink-soft">{description}</Base.Description>
              ) : null}
            </div>
            {children}
            <Base.Close
              render={
                <IconButton label="Close" className="absolute top-3.5 right-3.5">
                  <X />
                </IconButton>
              }
            />
          </Base.Popup>
        </Base.Viewport>
      </Base.Portal>
    </Base.Root>
  );
}

interface ConfirmProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  children: ReactNode;
  /** What the button does, as a verb and its object. Never just "OK". */
  confirmLabel: string;
  danger?: boolean;
  pending?: boolean;
  onConfirm: () => void;
}

/** Before something that cannot be undone. Says what will happen, on the button too. */
export function Confirm({
  open,
  onOpenChange,
  title,
  children,
  confirmLabel,
  danger,
  pending,
  onConfirm,
}: ConfirmProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title={title}>
      <div className="grid gap-5">
        <div className="grid gap-3 text-pretty">{children}</div>
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            onClick={() => {
              onOpenChange(false);
            }}
          >
            Cancel
          </Button>
          <Button look={danger ? 'danger' : 'primary'} pending={pending} onClick={onConfirm}>
            {confirmLabel}
          </Button>
        </div>
      </div>
    </Dialog>
  );
}

/** A button that opens a dialog, for the usual case where nothing else has to know whether it is open. */
export function useOpen(): {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  show: () => void;
  close: () => void;
} {
  const [open, setOpen] = useState(false);
  return {
    open,
    onOpenChange: setOpen,
    show: () => {
      setOpen(true);
    },
    close: () => {
      setOpen(false);
    },
  };
}
