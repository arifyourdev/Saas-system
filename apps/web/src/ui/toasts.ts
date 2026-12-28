import { Toast } from '@base-ui/react/toast';

type Manager = ReturnType<typeof Toast.createToastManager<object>>;

export interface Toasts {
  manager: Manager;
  good: (text: string) => void;
  /** Stays longer, and is read out at once by a screen reader. */
  bad: (text: string) => void;
}

export function createToasts(): Toasts {
  const manager: Manager = Toast.createToastManager<object>();
  return {
    manager,
    good: (title) => {
      manager.add({ title, type: 'good' });
    },
    bad: (title) => {
      manager.add({ title, type: 'bad', priority: 'high', timeout: 12_000 });
    },
  };
}
