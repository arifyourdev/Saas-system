import createClient, { type Client } from 'openapi-fetch';

import type { Session } from '@/session/session';
import { ApiError, NoAnswer, toError } from './problem';
import { RetryKeys } from './retry-keys';
import type { paths } from './schema';

export type Api = Client<paths>;

interface Dependencies {
  apiUrl: string;
  fetch: typeof fetch;
  session: Session;
  /** Asks for the password or a code. False if the person changed their mind. */
  confirmIdentity: () => Promise<boolean>;
  wait?: (ms: number) => Promise<void>;
}

/** Used before anyone is signed in, so a missing token is no reason to go to the sign-in page. */
const open = /^\/v1\/(auth\/|plans$|invitations\/preview$)/;
const retryDelaysMs = [600, 2_000];
const passing = new Set([502, 503, 504]);

/**
 * The API with the types of its own description, and everything that every call needs: the token, a new one when it
 * was refused, confirming who you are, and repeating a lost request without doing its work twice.
 */
export function createApi(deps: Dependencies): Api {
  const keys = new RetryKeys();
  const wait = deps.wait ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));

  const once = async (request: Request, token: string | null): Promise<Response> => {
    const copy = request.clone();
    if (token) copy.headers.set('authorization', `Bearer ${token}`);
    try {
      return await deps.fetch(copy);
    } catch (cause) {
      if (request.signal.aborted) throw cause;
      throw new NoAnswer(cause);
    }
  };

  /** Repeats only what the server recognizes as the same request. TanStack Query repeats reading by itself. */
  const patiently = async (
    request: Request,
    token: string | null,
    repeatable: boolean,
  ): Promise<Response> => {
    for (const delay of repeatable ? retryDelaysMs : []) {
      const response = await once(request, token).catch((error: unknown) => {
        if (error instanceof NoAnswer) return null;
        throw error;
      });
      if (response && !passing.has(response.status) && !(await isStillRunning(response))) return response;
      const asked = Number(response?.headers.get('retry-after') ?? 0) * 1000;
      await wait(Math.max(delay, asked));
    }
    return await once(request, token);
  };

  const send = async (request: Request): Promise<Response> => {
    const { pathname } = new URL(request.url);
    const isOpen = open.test(pathname);
    const key =
      request.method === 'POST' && /^\/v1\/orgs(\/|$)/.test(pathname) ? await keys.for(request) : null;
    if (key) request.headers.set('idempotency-key', key.value);

    let token = isOpen ? null : await deps.session.token();
    if (!isOpen && token === null) throw signedOut();
    let response = await patiently(request, token, key !== null);
    if (response.status === 401 && token !== null) {
      token = await deps.session.renew(token);
      if (token === null) throw signedOut();
      response = await patiently(request, token, key !== null);
    }
    if (response.status === 403 && token !== null) {
      const error = await toError(response);
      if (error instanceof ApiError && error.code === 'reauthentication_required') {
        if (await deps.confirmIdentity()) response = await patiently(request, token, key !== null);
      }
    }
    // From here on the outcome is known. A later request with the same content is a new one.
    if (key && !passing.has(response.status)) keys.forget(key);
    return response;
  };

  // Cookies go only to the sign-in routes, because their path says so.
  return createClient<paths>({ baseUrl: deps.apiUrl, credentials: 'include', fetch: send });
}

const signedOut = () =>
  new ApiError({
    type: 'about:blank',
    title: 'Sign in to continue',
    status: 401,
    code: 'unauthenticated',
    requestId: '',
  });

async function isStillRunning(response: Response): Promise<boolean> {
  if (response.status !== 409) return false;
  const error = await toError(response);
  return error instanceof ApiError && error.code === 'request_in_progress';
}

/** Gives the body, or throws. Lets a failure reach the place that shows it. */
export async function ok<T>(call: Promise<{ data?: T; response: Response; error?: unknown }>): Promise<T> {
  const { data, response, error } = await call;
  if (response.ok) return data as T;
  // The body was read already, so it is wrapped again for the one place that understands it.
  throw await toError(
    new Response(JSON.stringify(error ?? null), { status: response.status, headers: response.headers }),
  );
}

/** For If-Match: change it only if it is still the version that this person saw. */
export const ifVersion = (version: number): { 'If-Match': string } => ({ 'If-Match': `"${version}"` });
