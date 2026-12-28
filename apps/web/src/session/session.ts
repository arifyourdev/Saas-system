import { ApiError, NoAnswer, toError } from '@/api/problem';

export type SessionState =
  /** Nobody asked yet, or the answer is on its way. */
  { status: 'unknown' } | { status: 'signed_in'; userId: string } | { status: 'signed_out' };

export interface AccessToken {
  accessToken: string;
  expiresIn: number;
}

interface Dependencies {
  apiUrl: string;
  fetch: typeof fetch;
  /** Tells the other tabs of this browser, which share the cookie. */
  channel: Pick<BroadcastChannel, 'postMessage' | 'addEventListener'> | null;
  now?: () => number;
}

type Message = { type: 'signed_out' } | { type: 'signed_in'; userId: string };

/** Ask for a new one this long before the old one ends, so that none ends on its way to the server. */
const marginMs = 30_000;

/**
 * Who is signed in, in this tab. The access token lives only in this object, so a reload forgets it and so does a
 * script that searches the browser's storage. The refresh token is in a cookie that no script can read.
 */
export class Session {
  #state: SessionState = { status: 'unknown' };
  #token: { value: string; endsAt: number } | null = null;
  #refreshing: Promise<string | null> | null = null;
  readonly #listeners = new Set<() => void>();
  readonly #now: () => number;

  constructor(private readonly deps: Dependencies) {
    this.#now = deps.now ?? Date.now;
    deps.channel?.addEventListener('message', ({ data }: MessageEvent<Message>) => {
      if (data.type === 'signed_out') this.#end();
      // The cookie now belongs to that session. Reading it again keeps this tab from showing one person the data of
      // another.
      else if (this.#state.status !== 'signed_in' || this.#state.userId !== data.userId) void this.renew();
    });
  }

  readonly subscribe = (listener: () => void): (() => void) => {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  };
  readonly state = (): SessionState => this.#state;

  /** Null means nobody is signed in. Throws NoAnswer if that cannot be found out now. */
  async token(): Promise<string | null> {
    if (this.#token && this.#token.endsAt - marginMs > this.#now()) return this.#token.value;
    if (this.#state.status === 'signed_out') return null;
    return await this.renew();
  }

  /** Swaps the cookie for a new access token. Callers that arrive together share one request. */
  renew(refused?: string): Promise<string | null> {
    // Another caller has already replaced the one that was refused.
    if (refused !== undefined && this.#token && this.#token.value !== refused) {
      return Promise.resolve(this.#token.value);
    }
    this.#refreshing ??= this.#refresh().finally(() => {
      this.#refreshing = null;
    });
    return this.#refreshing;
  }

  /** After signing in, with the answer of the API. */
  adopt({ accessToken, expiresIn }: AccessToken): void {
    const userId = subjectOf(accessToken);
    const isNew = this.#state.status !== 'signed_in' || this.#state.userId !== userId;
    this.#token = { value: accessToken, endsAt: this.#now() + expiresIn * 1000 };
    if (!isNew) return;
    this.#set({ status: 'signed_in', userId });
    this.deps.channel?.postMessage({ type: 'signed_in', userId } satisfies Message);
  }

  async signOut(): Promise<void> {
    const response = await this.#post('logout');
    if (!response.ok) throw await toError(response);
    this.#end();
    this.deps.channel?.postMessage({ type: 'signed_out' } satisfies Message);
  }

  /** The server ended it: signed out elsewhere, or the account was closed. */
  ended(): void {
    this.#end();
  }

  async #refresh(): Promise<string | null> {
    const response = await this.#post('refresh');
    if (response.ok) {
      const token = (await response.json()) as AccessToken;
      this.adopt(token);
      return token.accessToken;
    }
    const error = await toError(response);
    if (!(error instanceof ApiError) || error.code !== 'unauthenticated') throw error;
    this.#end();
    return null;
  }

  async #post(action: 'refresh' | 'logout'): Promise<Response> {
    try {
      return await this.deps.fetch(`${this.deps.apiUrl}/v1/auth/${action}`, {
        method: 'POST',
        credentials: 'include',
      });
    } catch (cause) {
      throw new NoAnswer(cause);
    }
  }

  #end(): void {
    this.#token = null;
    this.#set({ status: 'signed_out' });
  }

  #set(state: SessionState): void {
    if (state.status === this.#state.status && state.status !== 'signed_in') return;
    this.#state = state;
    for (const listener of this.#listeners) listener();
  }
}

/** Only to notice that the person changed. The server checks the signature; this page trusts it for nothing. */
function subjectOf(token: string): string {
  const payload = token.split('.')[1] ?? '';
  const bytes = Uint8Array.from(atob(payload.replaceAll('-', '+').replaceAll('_', '/')), (c) =>
    c.charCodeAt(0),
  );
  const { sub } = JSON.parse(new TextDecoder().decode(bytes)) as { sub?: unknown };
  return typeof sub === 'string' ? sub : '';
}
