import { tooMuchAtOnce } from '../errors/app-error.js';

interface Rules {
  /** How many run at once, and how many of these for one organization. */
  all: number;
  forOne: number;
  /** How many of one organization may wait. The next one is refused. */
  waiting?: number;
  /** An organization pauses after each piece of work: so many times as long as that took, but at most a second. */
  rest?: number;
}

/**
 * Decides who works with the database next. Everyone waits in one line and is served in order, except that an
 * organization that already has its largest share is passed over until something of it ends. So its slow queries cannot
 * take every connection of a server, and at other times it is treated like all others, however many people it has.
 */
export class Turns {
  readonly #running = new Map<string | null, number>();
  #free: number;
  readonly #waiting: { key: string | null; start: () => void }[] = [];

  constructor(private readonly rules: Rules) {
    this.#free = rules.all;
  }

  /** The key is the organization. null: work for nobody in particular, which has no share of its own to exceed. */
  async take<T>(key: string | null, work: () => Promise<T>): Promise<T> {
    const { waiting = Infinity, rest = 0 } = this.rules;
    // Whoever still waits could not start with the places that are free now, so this overtakes nobody.
    if (this.#canStart(key)) this.#start(key);
    else if (this.#waiting.filter((other) => other.key === key).length >= waiting) {
      throw tooMuchAtOnce('organization');
    } else await new Promise<void>((start) => this.#waiting.push({ key, start }));

    const began = performance.now();
    try {
      return await work();
    } finally {
      const pause = Math.min(1_000, rest * (performance.now() - began));
      const leave = () => {
        this.#leave(key);
      };
      this.#free++;
      if (pause > 0) setTimeout(leave, pause).unref();
      else leave();
      this.#startNext();
    }
  }

  #canStart(key: string | null): boolean {
    return this.#free > 0 && (key === null || (this.#running.get(key) ?? 0) < this.rules.forOne);
  }

  #start(key: string | null): void {
    this.#free--;
    this.#running.set(key, (this.#running.get(key) ?? 0) + 1);
  }

  /** From now on the organization may start something else. */
  #leave(key: string | null): void {
    const running = (this.#running.get(key) ?? 0) - 1;
    if (running > 0) this.#running.set(key, running);
    else this.#running.delete(key);
    this.#startNext();
  }

  #startNext(): void {
    const next = this.#waiting.findIndex((other) => this.#canStart(other.key));
    const [first] = next < 0 ? [] : this.#waiting.splice(next, 1);
    if (!first) return;
    this.#start(first.key);
    first.start();
  }
}
