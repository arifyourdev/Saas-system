import { describe, expect, it, vi } from 'vitest';

import { NoAnswer } from '@/api/problem';
import { Session } from '@/session/session';
import { json, problem, tokenFor } from './support.js';

const signedIn = (userId: string, mark = '') =>
  json(200, { status: 'signed_in', accessToken: tokenFor(userId, mark), expiresIn: 600 });

/** A browser with this session in one of its tabs. */
function open(...answers: (() => Response | Promise<Response>)[]) {
  let now = 1_000_000;
  const posted: unknown[] = [];
  let hear: (event: MessageEvent) => void = () => undefined;
  const fetch = vi.fn<typeof globalThis.fetch>(async () => {
    const answer = answers.shift();
    if (!answer) throw new Error('One request too many');
    return await answer();
  });
  const session = new Session({
    apiUrl: 'https://api.test',
    fetch,
    now: () => now,
    channel: {
      postMessage: (message: unknown) => posted.push(message),
      addEventListener: (_: string, listener: unknown) => {
        hear = listener as typeof hear;
      },
    },
  });
  return {
    session,
    fetch,
    posted,
    pass: (seconds: number) => {
      now += seconds * 1000;
    },
    otherTabSays: (data: unknown) => {
      hear({ data } as MessageEvent);
    },
  };
}

describe('Session', () => {
  it('asks once for everyone who needs a token at the same moment', async () => {
    const { session, fetch } = open(() => signedIn('ann'));
    const tokens = await Promise.all([session.token(), session.token(), session.token()]);
    expect(new Set(tokens)).toEqual(new Set([tokenFor('ann')]));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(fetch).toHaveBeenCalledWith('https://api.test/v1/auth/refresh', {
      method: 'POST',
      credentials: 'include',
    });
    expect(session.state()).toEqual({ status: 'signed_in', userId: 'ann' });
  });

  it('gets the next token shortly before the old one ends', async () => {
    const { session, fetch, pass } = open(
      () => signedIn('ann', 'first'),
      () => signedIn('ann', 'second'),
    );
    await session.token();
    pass(569);
    expect(await session.token()).toBe(tokenFor('ann', 'first'));
    pass(2);
    expect(await session.token()).toBe(tokenFor('ann', 'second'));
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('does not renew twice when two requests are refused with the same token', async () => {
    const { session, fetch } = open(
      () => signedIn('ann', 'first'),
      () => signedIn('ann', 'second'),
    );
    const old = await session.token();
    await session.renew(old ?? '');
    expect(await session.renew(old ?? '')).toBe(tokenFor('ann', 'second'));
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it('knows that nobody is signed in, and then stops asking', async () => {
    const { session, fetch } = open(() => problem(401, 'unauthenticated'));
    expect(await session.token()).toBeNull();
    expect(await session.token()).toBeNull();
    expect(session.state()).toEqual({ status: 'signed_out' });
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it('signs nobody out because the network or the server fails', async () => {
    const { session, pass } = open(
      () => signedIn('ann'),
      () => Promise.reject(new TypeError('offline')),
      () => problem(500, 'internal_error'),
      () => signedIn('ann', 'later'),
    );
    await session.token();
    pass(600);
    await expect(session.token()).rejects.toBeInstanceOf(NoAnswer);
    await expect(session.token()).rejects.toThrow('internal_error');
    expect(session.state().status).toBe('signed_in');
    expect(await session.token()).toBe(tokenFor('ann', 'later'));
  });

  it('tells the other tabs who signed in and out', async () => {
    const { session, posted } = open(() => json(200, { status: 'accepted' }));
    session.adopt({ accessToken: tokenFor('ann'), expiresIn: 600 });
    await session.signOut();
    expect(posted).toEqual([{ type: 'signed_in', userId: 'ann' }, { type: 'signed_out' }]);
    expect(session.state().status).toBe('signed_out');
  });

  it('stays signed in when signing out fails', async () => {
    const { session, posted } = open(() => problem(500, 'internal_error'));
    session.adopt({ accessToken: tokenFor('ann'), expiresIn: 600 });
    await expect(session.signOut()).rejects.toThrow();
    expect(session.state().status).toBe('signed_in');
    expect(posted).toHaveLength(1);
  });

  it('follows another tab to another person', async () => {
    const { session, otherTabSays } = open(() => signedIn('ben'));
    session.adopt({ accessToken: tokenFor('ann'), expiresIn: 600 });
    const changed = vi.fn();
    session.subscribe(changed);
    otherTabSays({ type: 'signed_in', userId: 'ben' });
    await vi.waitFor(() => {
      expect(session.state()).toEqual({ status: 'signed_in', userId: 'ben' });
    });
    expect(changed).toHaveBeenCalledTimes(1);
    otherTabSays({ type: 'signed_out' });
    expect(session.state().status).toBe('signed_out');
  });
});
