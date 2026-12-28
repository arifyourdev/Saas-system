import { createStore, type StoreApi } from 'zustand/vanilla';

/**
 * Asks someone to prove again who they are, for steps that a stranger at an unlocked computer must not take. Requests
 * wait for it in the API client, so no page has to know about it.
 */
export class IdentityCheck {
  readonly store: StoreApi<{ open: boolean }> = createStore(() => ({ open: false }));
  #waiting: ((confirmed: boolean) => void)[] = [];

  readonly request = (): Promise<boolean> => {
    this.store.setState({ open: true });
    return new Promise((resolve) => this.#waiting.push(resolve));
  };

  readonly finish = (confirmed: boolean): void => {
    const waiting = this.#waiting;
    this.#waiting = [];
    this.store.setState({ open: false });
    for (const resolve of waiting) resolve(confirmed);
  };
}
