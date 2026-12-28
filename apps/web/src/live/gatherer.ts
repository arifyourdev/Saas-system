import { hashKey, type QueryKey } from '@tanstack/react-query';

/**
 * On a busy board something changes several times a second. Reading everything again each time would keep the server
 * busy with answers that are already out of date. The first change shows at once, and further ones together a little
 * later.
 */
export class Gatherer {
  readonly #waiting = new Map<string, QueryKey>();
  #timer: ReturnType<typeof setTimeout> | null = null;

  constructor(
    private readonly read: (keys: QueryKey[]) => void,
    private readonly pauseMs = 2_500,
  ) {}

  add(keys: QueryKey[]): void {
    for (const key of keys) this.#waiting.set(hashKey(key), key);
    if (this.#timer === null) this.#flush();
  }

  stop(): void {
    if (this.#timer !== null) clearTimeout(this.#timer);
    this.#timer = null;
    this.#waiting.clear();
  }

  #flush(): void {
    this.#timer = null;
    if (this.#waiting.size === 0) return;
    const keys = [...this.#waiting.values()];
    this.#waiting.clear();
    this.#timer = setTimeout(() => {
      this.#flush();
    }, this.pauseMs);
    this.read(keys);
  }
}
