interface Key {
  value: string;
  content: string;
}

/**
 * Keys that let the server recognize a request it has already done. When no answer came back, nobody knows whether it
 * was done. If the person then presses the button again, the same key goes along and nothing is created twice.
 */
export class RetryKeys {
  readonly #open = new Map<string, { value: string; since: number }>();

  constructor(
    private readonly now: () => number = Date.now,
    /** The server remembers keys for a day. Nobody presses the same button again after an hour and means the same. */
    private readonly keepMs = 60 * 60_000,
  ) {}

  async for(request: Request): Promise<Key> {
    const content = `${request.url} ${await request.clone().text()}`;
    const known = this.#open.get(content);
    if (known && this.now() - known.since < this.keepMs) return { value: known.value, content };
    const value = crypto.randomUUID();
    this.#open.set(content, { value, since: this.now() });
    return { value, content };
  }

  forget({ content }: Key): void {
    this.#open.delete(content);
  }
}
