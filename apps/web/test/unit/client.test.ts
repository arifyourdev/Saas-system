import { describe, expect, it, vi } from 'vitest';

import { createApi, ok } from '@/api/client';
import { ApiError, describeError, NoAnswer } from '@/api/problem';
import { withLimit } from '@/api/with-limit';
import { json, orgId, problem } from './support.js';

type Answer = (request: Request) => Response | Promise<Response>;

function open(answers: Answer[], tokens: (string | null)[] = ['new']) {
  const requests: Request[] = [];
  const confirmIdentity = vi.fn(() => Promise.resolve(true));
  const wait = vi.fn(() => Promise.resolve());
  const renew = vi.fn(() => Promise.resolve(tokens.shift() ?? null));
  const token = vi.fn(() => Promise.resolve<string | null>('old'));
  const api = createApi({
    apiUrl: 'https://api.test',
    session: { token, renew } as never,
    confirmIdentity,
    wait,
    fetch: async (input) => {
      const request = input as Request;
      requests.push(request.clone());
      const answer = answers.shift();
      if (!answer) throw new Error('One request too many');
      return await answer(request);
    },
  });
  return { api, requests, confirmIdentity, renew, token, wait };
}

const offline = () => Promise.reject(new TypeError('offline'));
/** A network that swallows everything. Only giving up ends the waiting. */
const silence: typeof fetch = (_input, init) =>
  new Promise((_resolve, reject) => {
    init?.signal?.addEventListener('abort', () => {
      reject(init.signal?.reason as Error);
    });
  });
const me = () => json(200, { id: 'ann' });
const label = { params: { path: { orgId } }, body: { name: 'Bug', color: '#ff0000' } };
const created = () => json(201, { id: 'l1' });
const keyOf = (request: Request | undefined) => request?.headers.get('idempotency-key');

describe('API client', () => {
  it('sends the token, and a new one when the old one is refused', async () => {
    const { api, requests, renew } = open([() => problem(401, 'unauthenticated'), me]);
    await ok(api.GET('/v1/me'));
    expect(requests.map((request) => request.headers.get('authorization'))).toEqual([
      'Bearer old',
      'Bearer new',
    ]);
    expect(renew).toHaveBeenCalledWith('old');
  });

  it('gives up when the session is over, without a loop', async () => {
    const { api, requests } = open([() => problem(401, 'unauthenticated')], [null]);
    await expect(ok(api.GET('/v1/me'))).rejects.toMatchObject({ code: 'unauthenticated' });
    expect(requests).toHaveLength(1);
  });

  it('asks nobody to sign in for what anyone can read', async () => {
    const { api, requests, token } = open([() => json(200, { data: [] })]);
    await ok(api.GET('/v1/plans'));
    expect(token).not.toHaveBeenCalled();
    expect(requests[0]?.headers.has('authorization')).toBe(false);
  });

  it('repeats a creation that got no answer, with the same key', async () => {
    const { api, requests, wait } = open([offline, () => new Response('', { status: 502 }), created]);
    await ok(api.POST('/v1/orgs/{orgId}/labels', label));
    expect(requests).toHaveLength(3);
    expect(new Set(requests.map(keyOf)).size).toBe(1);
    expect(keyOf(requests[0])).toMatch(/^[0-9a-f-]{36}$/);
    expect(wait).toHaveBeenCalledTimes(2);
    expect(await requests[2]?.json()).toEqual(label.body);
  });

  it.each([
    ['nothing', offline],
    ['a proxy without an answer of the server', () => new Response('', { status: 503 })],
  ])('keeps the key when the last attempt met %s and the person presses again', async (_, last) => {
    const { api, requests } = open([offline, offline, last, created, created]);
    await expect(ok(api.POST('/v1/orgs/{orgId}/labels', label))).rejects.toBeInstanceOf(NoAnswer);
    await ok(api.POST('/v1/orgs/{orgId}/labels', label));
    expect(keyOf(requests[3])).toBe(keyOf(requests[0]));
    // The outcome is known now, so the same again means a second one.
    await ok(api.POST('/v1/orgs/{orgId}/labels', label));
    expect(keyOf(requests[4])).not.toBe(keyOf(requests[0]));
  });

  it('does not wait for ever when the network is silent', async () => {
    const api = createApi({
      apiUrl: 'https://api.test',
      session: { token: () => Promise.resolve('old') } as never,
      confirmIdentity: () => Promise.resolve(true),
      fetch: withLimit(silence, 20),
    });
    await expect(ok(api.GET('/v1/me'))).rejects.toBeInstanceOf(NoAnswer);
    await expect(withLimit(silence, 20)('https://api.test')).rejects.toMatchObject({ name: 'TimeoutError' });
    // Leaving a page still stops its requests at once.
    const page = new AbortController();
    const request = new Request('https://api.test/v1/me', { signal: page.signal });
    const left = withLimit(silence, 60_000)(request);
    page.abort();
    await expect(left).rejects.toMatchObject({ name: 'AbortError' });
  });

  it('waits for a first attempt that is still running', async () => {
    const { api, requests } = open([() => problem(409, 'request_in_progress'), created]);
    await ok(api.POST('/v1/orgs/{orgId}/labels', label));
    expect(requests).toHaveLength(2);
  });

  it('does not repeat other changes, which the server could do twice', async () => {
    const { api, requests } = open([offline]);
    const change = api.PUT('/v1/me/name', { body: { displayName: 'Ann' } });
    await expect(ok(change)).rejects.toBeInstanceOf(NoAnswer);
    expect(requests).toHaveLength(1);
    expect(keyOf(requests[0])).toBeNull();
  });

  it('confirms who you are and then goes on', async () => {
    const refused = () => problem(403, 'reauthentication_required');
    const { api, requests, confirmIdentity } = open([refused, () => json(200, { status: 'accepted' })]);
    await ok(api.PUT('/v1/me/password', { body: { password: 'long enough words' } }));
    expect(confirmIdentity).toHaveBeenCalledTimes(1);
    expect(requests).toHaveLength(2);
    expect(await requests[1]?.json()).toEqual({ password: 'long enough words' });
  });

  it('shows the refusal when someone does not confirm', async () => {
    const { api, confirmIdentity } = open([() => problem(403, 'reauthentication_required')]);
    confirmIdentity.mockResolvedValue(false);
    await expect(ok(api.DELETE('/v1/me/mfa/totp'))).rejects.toMatchObject({
      code: 'reauthentication_required',
    });
  });

  it('gives problems the words that a person needs', async () => {
    const limited = () =>
      problem(429, 'rate_limited', { title: 'Too many requests' }, { 'retry-after': '125' });
    const { api } = open([
      limited,
      () => new Response('<html>', { status: 200 }),
      () => new Response('', { status: 504 }),
    ]);
    const error = await ok(api.GET('/v1/me')).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(ApiError);
    expect(describeError(error)).toBe('Too many requests. Try again in 3 minutes.');
    await expect(ok(api.GET('/v1/me'))).rejects.toThrow();
    await expect(ok(api.GET('/v1/me'))).rejects.toBeInstanceOf(NoAnswer);
    expect(describeError(new Error('secret detail'))).not.toContain('secret');
  });
});
