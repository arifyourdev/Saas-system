import type { Hint } from '@saas/contracts';

/** Versions that this tab made itself and already shows. Hints about them ask for nothing new. */
export class KnownVersions {
  readonly #versions = new Map<string, number>();

  saw({ id, version }: { id: string; version: number }): void {
    this.#versions.delete(id);
    this.#versions.set(id, version);
    // Hints follow a change within seconds, so only the newest ones are of use.
    if (this.#versions.size > 200) this.#versions.delete(this.#versions.keys().next().value ?? '');
  }

  covers({ type, id, version }: Hint): boolean {
    if (type !== 'task.updated' || id === null || version === null) return false;
    return (this.#versions.get(id) ?? 0) >= version;
  }
}
