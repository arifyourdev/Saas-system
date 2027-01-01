import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

import type { NestFastifyApplication } from '@nestjs/platform-fastify';
import { hash } from '@node-rs/argon2';
import { exportJWK, SignJWT, type JWTPayload } from 'jose';
import { afterAll, beforeAll, beforeEach, describe, expect, test, vi } from 'vitest';

import { currentStep, totpCode } from '../../src/modules/identity/domain/totp.js';
import { CleanUpIdentity } from '../../src/modules/identity/index.js';
import {
  admin,
  baseEnv,
  Browser,
  count,
  goodPassword,
  linkToken,
  mails,
  mailTo,
  newEmail,
  signingKey,
  startApi,
  startWorker,
  webUrl,
} from './support.js';

let app: NestFastifyApplication;
let worker: NestFastifyApplication;

/** Stands in for the outside world. Anything not listed, such as the mailbox, is a real request. */
const outside = new Map<string, (request: Request) => Response | Promise<Response>>();
const realFetch = globalThis.fetch;
const leaked = 'leaked password 2026';

beforeAll(async () => {
  vi.stubGlobal('fetch', async (input: string | URL, init?: RequestInit) => {
    const { host, pathname } = new URL(input);
    const answer = outside.get(`${host}${pathname}`) ?? outside.get(host);
    return answer ? await answer(new Request(input, init)) : await realFetch(input, init);
  });
  [app, worker] = await Promise.all([startApi(), startWorker()]);
});
beforeEach(() => {
  outside.set('api.pwnedpasswords.com', (request) => {
    const digest = createHash('sha1').update(leaked).digest('hex').toUpperCase();
    const known = request.url.endsWith(digest.slice(0, 5));
    return new Response(`${'0'.repeat(35)}:0\r\n${known ? `${digest.slice(5)}:42` : ''}`);
  });
});
afterAll(() => vi.unstubAllGlobals());

const browser = () => new Browser(app);
const login = (b: Browser, email: string, password = goodPassword) =>
  b.post('/v1/auth/login', { email, password });

async function signUp(
  email = newEmail(),
  b = browser(),
): Promise<{ b: Browser; email: string; userId: string }> {
  expect((await b.post('/v1/auth/register', { email })).status).toBe(202);
  const token = linkToken(await mailTo(email, /Finish creating/));
  const done = await b.post('/v1/auth/register/complete', {
    token,
    displayName: 'Ann',
    password: goodPassword,
  });
  expect(done.status).toBe(200);
  return { b, email, userId: (await b.get('/v1/me')).body.id as string };
}

/** Makes the last proof of identity too old for sensitive changes. */
const age = (userId: string) =>
  admin.query(
    `UPDATE identity.sessions SET authenticated_at = now() - interval '11 minutes' WHERE user_id = $1`,
    [userId],
  );

const decode32 = (text: string): Buffer => {
  const bits = Array.from(text, (c) =>
    'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0'),
  ).join('');
  return Buffer.from((bits.match(/.{8}/g) ?? []).map((byte) => parseInt(byte, 2)));
};

async function turnOnMfa(b: Browser): Promise<{ code: (step?: number) => string; recoveryCodes: string[] }> {
  const { secret } = (await b.post('/v1/me/mfa/totp')).body as { secret: string };
  const code = (step = 0) => totpCode(decode32(secret), currentStep() + step);
  // The previous step's code, so the current one is still unused. At the end of a step it would arrive too late.
  const left = 30_000 - (Date.now() % 30_000);
  if (left < 1_000) await sleep(left);
  const answer = await b.post('/v1/me/mfa/totp/confirm', { code: code(-1) });
  expect(answer.status).toBe(200);
  return { code, recoveryCodes: (answer.body as { recoveryCodes: string[] }).recoveryCodes };
}

describe('registration', () => {
  test('by emailed link, then sign out ends access at once', async () => {
    const { b, email } = await signUp();
    expect((await b.get('/v1/me')).body).toMatchObject({
      email,
      displayName: 'Ann',
      hasPassword: true,
      mfaEnabled: false,
    });
    expect((await b.post('/v1/auth/logout')).status).toBe(200);
    expect((await b.get('/v1/me')).status).toBe(401);
    expect((await b.post('/v1/auth/refresh')).status).toBe(401);
    expect((await login(b, email)).status).toBe(200);
  });

  test('the name can be changed later', async () => {
    const { b } = await signUp();
    const rename = (displayName: string) => b.send('PUT', '/v1/me/name', { displayName });
    expect((await rename('  Ann Lee ')).body).toMatchObject({ displayName: 'Ann Lee', hasPassword: true });
    expect((await b.get('/v1/me')).body.displayName).toBe('Ann Lee');
    expect((await rename(' ')).status).toBe(400);
    expect((await b.send('PUT', '/v1/me/name', { displayName: 'A', email: 'a@b.example' })).status).toBe(400);
  });

  test('says the same for a registered address, whose owner is told by email', async () => {
    const { email } = await signUp();
    const [known, unknown] = await Promise.all([
      browser().post('/v1/auth/register', { email: email.toUpperCase() }),
      browser().post('/v1/auth/register', { email: newEmail() }),
    ]);
    expect(known.body).toEqual(unknown.body);
    expect(known.status).toBe(unknown.status);
    expect((await mailTo(email, /already have/)).Text).not.toContain('#token');
  });

  test('a link works once, and only the newest one', async () => {
    const email = newEmail();
    const b = browser();
    await b.post('/v1/auth/register', { email });
    const first = linkToken(await mailTo(email, /Finish/));
    await b.post('/v1/auth/register', { email });
    await vi.waitUntil(async () => (await mails(email)).length === 2, { timeout: 5_000 });
    const second = (await mails(email)).map(linkToken).find((token) => token !== first) ?? '';
    const finish = (token: string) =>
      b.post('/v1/auth/register/complete', { token, displayName: 'A', password: goodPassword });
    expect((await finish(first)).body).toMatchObject({ code: 'invalid_link' });
    // Two clicks at the same moment
    const statuses = (await Promise.all([finish(second), finish(second)])).map((answer) => answer.status);
    expect(statuses.sort()).toEqual([200, 400]);
  });

  test('a working link is never stored', async () => {
    const email = newEmail();
    await browser().post('/v1/auth/register', { email });
    const token = linkToken(await mailTo(email, /Finish/));
    expect(token).toHaveLength(43);
    for (const table of ['core.outbox_events', 'identity.one_time_tokens']) {
      expect(await count(`${table} t WHERE t::text LIKE $1`, [`%${token}%`])).toBe(0);
    }
  });

  test('refuses a leaked password, but does not depend on the leak service', async () => {
    const email = newEmail();
    const b = browser();
    await b.post('/v1/auth/register', { email });
    const token = linkToken(await mailTo(email, /Finish/));
    const finish = (password: string) =>
      b.post('/v1/auth/register/complete', { token, displayName: 'A', password });
    expect((await finish('short')).body).toMatchObject({ errors: [{ path: 'password' }] });
    expect((await finish(leaked)).body).toMatchObject({
      code: 'validation_failed',
      errors: [{ path: 'password' }],
    });
    outside.set('api.pwnedpasswords.com', () => Promise.reject(new Error('down')));
    expect((await finish(leaked)).status).toBe(200);
  });

  test('repeated requests do not flood a mailbox', async () => {
    const email = newEmail();
    for (let i = 0; i < 8; i++)
      expect((await browser().post('/v1/auth/register', { email })).status).toBe(202);
    await mailTo(email, /Finish/);
    expect(
      await count(`core.outbox_events e JOIN identity.users u ON u.id = e.aggregate_id WHERE u.email = $1`, [
        email,
      ]),
    ).toBe(3);
  });
});

describe('password guessing', () => {
  const without = ({ body }: { body: object }) => ({ ...body, requestId: undefined, detail: undefined });

  test('gives the same answers whether or not the account exists', async () => {
    const { email } = await signUp();
    const attempts = async (address: string) => {
      const seen: unknown[] = [];
      for (let i = 0; i < 7; i++) {
        const answer = await login(browser(), address, 'wrong password');
        seen.push([answer.status, without(answer), answer.headers['retry-after']]);
      }
      return seen;
    };
    const [real, invented] = await Promise.all([attempts(email), attempts(newEmail())]);
    expect(real).toEqual(invented);
    expect(real.map((entry) => (entry as [number])[0])).toEqual([401, 401, 401, 401, 401, 429, 429]);
    // The right password does not get past the delay either, or it would confirm a guess.
    expect((await login(browser(), email)).status).toBe(429);
  });

  test('a burst of parallel guesses counts in full', async () => {
    const { email } = await signUp();
    const answers = await Promise.all(
      Array.from({ length: 40 }, () => login(browser(), email, 'wrong password')),
    );
    expect(answers.filter((answer) => answer.status === 401)).toHaveLength(5);
    expect(answers.filter((answer) => answer.status === 429)).toHaveLength(35);
  });

  test('strangers cannot lock out the owner, whose browser is known', async () => {
    const { b, email } = await signUp();
    for (let i = 0; i < 8; i++) await login(browser(), email, 'wrong password');
    expect((await login(browser(), email)).status).toBe(429);
    expect((await login(b, email)).status).toBe(200);
  });

  test('one address cannot try one password on many accounts without limit', async () => {
    const b = browser();
    const statuses: number[] = [];
    for (let i = 0; i < 52; i++) statuses.push((await login(b, newEmail(), 'Summer2026!!')).status);
    expect(statuses.slice(0, 50).every((status) => status === 401)).toBe(true);
    expect(statuses[51]).toBe(429);
  });

  test('is in the login history with its origin', async () => {
    const { b, email } = await signUp();
    const stranger = browser();
    await login(stranger, email, 'wrong password');
    const first = (await b.get('/v1/me/login-history?limit=1')).body;
    expect(first.data).toMatchObject([
      { outcome: 'bad_password', ip: stranger.ip, device: 'Chrome on Windows' },
    ]);
    const second = (await b.get(`/v1/me/login-history?limit=1&cursor=${first.nextCursor as string}`)).body;
    expect(second).toMatchObject({ data: [{ outcome: 'success' }], nextCursor: null });
    for (const cursor of [
      'x',
      Buffer.from(JSON.stringify({ position: '99-99-99', id: randomUUID() })).toString('base64url'),
    ]) {
      expect((await b.get(`/v1/me/login-history?cursor=${cursor}`)).status).toBe(400);
    }
  });
});

describe('sessions', () => {
  const refreshCookie = (b: Browser) => b.cookies.get('refresh')?.value ?? '';
  const withCookie = (value: string) => {
    const b = browser();
    b.cookies.set('refresh', { value, path: '/v1/auth', raw: '' });
    return b;
  };
  const passGrace = (value: string) =>
    admin.query(
      `UPDATE identity.refresh_tokens SET used_at = now() - interval '11 seconds' WHERE token_hash = sha256($1)`,
      [Buffer.from(value)],
    );

  test('a copied refresh token ends the session for both and warns the owner', async () => {
    const { b, email } = await signUp();
    const stolen = refreshCookie(b);
    expect((await b.post('/v1/auth/refresh')).status).toBe(200);
    expect(refreshCookie(b)).not.toBe(stolen);
    await passGrace(stolen);
    expect((await withCookie(stolen).post('/v1/auth/refresh')).status).toBe(401);
    expect((await b.get('/v1/me')).status).toBe(401);
    expect((await b.post('/v1/auth/refresh')).status).toBe(401);
    await mailTo(email, /ended one of your sessions/);
  });

  test('several tabs refreshing together all succeed with the same cookie', async () => {
    const { b } = await signUp();
    const tabs = Array.from({ length: 6 }, () => withCookie(refreshCookie(b)));
    const answers = await Promise.all(tabs.map((tab) => tab.post('/v1/auth/refresh')));
    expect(answers.map((answer) => answer.status)).toEqual(Array(6).fill(200));
    const cookies = new Set(tabs.map(refreshCookie));
    expect(cookies.size).toBe(1);
    expect((await withCookie([...cookies][0] ?? '').post('/v1/auth/refresh')).status).toBe(200);
  });

  test('a late tab does not put an outdated cookie back', async () => {
    const { b } = await signUp();
    const old = refreshCookie(b);
    await b.post('/v1/auth/refresh');
    await b.post('/v1/auth/refresh');
    const late = withCookie(old);
    const answer = await late.post('/v1/auth/refresh');
    expect(answer.status).toBe(200);
    expect(answer.headers['set-cookie']?.toString()).not.toMatch(/refresh=\w/);
  });

  test('are listed, and can be ended from another device', async () => {
    const { b, email } = await signUp();
    const phone = browser();
    phone.userAgent = 'Mozilla/5.0 (iPhone) Version/19.0 Safari/604.1';
    await login(phone, email);
    expect((await mailTo(email, /New sign-in/)).Text).toContain('Safari on iPhone');
    const list = (await b.get('/v1/me/sessions')).body.data as {
      id: string;
      device: string;
      current: boolean;
    }[];
    expect(list.map(({ device, current }) => [device, current])).toEqual(
      expect.arrayContaining([
        ['Safari on iPhone', false],
        ['Chrome on Windows', true],
      ]),
    );
    const target = list.find((session) => !session.current)?.id ?? '';
    // Someone else cannot end it, or learn that it exists.
    expect((await (await signUp()).b.send('DELETE', `/v1/me/sessions/${target}`)).status).toBe(404);
    expect((await phone.get('/v1/me')).status).toBe(200);
    expect((await b.send('DELETE', `/v1/me/sessions/${target}`)).status).toBe(200);
    expect((await phone.get('/v1/me')).status).toBe(401);
    expect((await b.get('/v1/me')).status).toBe(200);
  });

  test('all others can be ended together', async () => {
    const { b, email } = await signUp();
    const others = [browser(), browser()];
    for (const other of others) await login(other, email);
    const work = async () =>
      (await Promise.all([b, ...others].map((one) => one.get('/v1/me')))).map(({ status }) => status);
    expect(await work()).toEqual([200, 200, 200]);
    expect((await b.send('DELETE', '/v1/me/sessions')).status).toBe(200);
    expect(await work()).toEqual([200, 401, 401]);
  });

  test('of a suspended user stop working', async () => {
    const { b, email, userId } = await signUp();
    await admin.query(`UPDATE identity.users SET status = 'suspended' WHERE id = $1`, [userId]);
    expect((await b.post('/v1/auth/refresh')).status).toBe(401);
    expect((await login(browser(), email)).body).toMatchObject({ code: 'forbidden' });
  });

  test('cookies are out of reach of scripts, other sites and other routes', async () => {
    const { b } = await signUp();
    const raw = b.cookies.get('refresh')?.raw;
    for (const part of ['HttpOnly', 'SameSite=Strict', 'Path=/v1/auth']) expect(raw).toContain(part);
    for (const origin of [null, 'https://evil.example']) {
      b.origin = origin;
      expect((await b.post('/v1/auth/refresh')).status).toBe(403);
      expect((await b.post('/v1/auth/logout')).status).toBe(403);
    }
    b.origin = webUrl;
    expect((await b.post('/v1/auth/refresh')).headers['cache-control']).toBe('no-store');

    const secure = new Browser(await startApi({ API_URL: 'https://api.example' }));
    await secure.get('/v1/auth/oauth/google');
    expect(secure.cookies.get('__Secure-oauth')?.raw).toContain('Secure');
  });
});

describe('access tokens', () => {
  test('are refused unless signed by us, for this API, and current', async () => {
    const { b, userId } = await signUp();
    const real = b.token ?? '';
    const { kid } = JSON.parse(Buffer.from(real.split('.')[0] ?? '', 'base64url').toString()) as {
      kid: string;
    };
    const { sid } = JSON.parse(Buffer.from(real.split('.')[1] ?? '', 'base64url').toString()) as {
      sid: string;
    };
    const { privateKey: stranger } = generateKeyPairSync('ed25519');
    const [, der = ''] = baseEnv.AUTH_SIGNING_KEYS.split(':');
    const ours = createPrivateKey({ key: Buffer.from(der, 'base64'), format: 'der', type: 'pkcs8' });
    const publicKey = createPublicKey(ours);
    const make = (
      key: Parameters<SignJWT['sign']>[0],
      change: { alg?: string; typ?: string; payload?: JWTPayload } = {},
    ) => {
      const now = Math.floor(Date.now() / 1000);
      return new SignJWT({
        sub: userId,
        sid,
        iss: baseEnv.API_URL,
        aud: 'saas-api',
        iat: now,
        exp: now + 60,
        ...change.payload,
      })
        .setProtectedHeader({ alg: change.alg ?? 'EdDSA', kid, typ: change.typ ?? 'at+jwt' })
        .sign(key);
    };
    const unsigned = `${Buffer.from('{"alg":"none","typ":"at+jwt"}').toString('base64url')}.${real.split('.')[1] ?? ''}.`;
    const publicBytes = Buffer.from(JSON.stringify(await exportJWK(publicKey)));
    const status = async (token: string) => {
      b.token = token;
      return (await b.get('/v1/me')).status;
    };
    expect(await status(await make(ours))).toBe(200); // shows that the forgeries below fail for the stated reason
    expect(await status(await make(stranger))).toBe(401);
    expect(await status(unsigned)).toBe(401);
    expect(await status(await make(publicBytes, { alg: 'HS256' }))).toBe(401);
    expect(await status(await make(ours, { typ: 'JWT' }))).toBe(401);
    expect(await status(await make(ours, { payload: { aud: 'other' } }))).toBe(401);
    expect(await status(await make(ours, { payload: { iss: 'https://evil.example' } }))).toBe(401);
    expect(await status(await make(ours, { payload: { exp: 1 } }))).toBe(401);
    expect(await status(await make(ours, { payload: { sid: randomUUID() } }))).toBe(401);
  });

  test('survive a key rotation, and the published keys contain no private part', async () => {
    const { b } = await signUp();
    const rotated = new Browser(
      await startApi({ AUTH_SIGNING_KEYS: `${signingKey('next')},${baseEnv.AUTH_SIGNING_KEYS}` }),
    );
    rotated.token = b.token;
    expect((await rotated.get('/v1/me')).status).toBe(200);
    const { keys } = (await rotated.get('/.well-known/jwks.json')).body as { keys: Record<string, string>[] };
    expect(keys.map((key) => key['kid'])).toEqual(['next', 'test1']);
    expect(keys.some((key) => 'd' in key)).toBe(false);
  });
});

describe('passwords', () => {
  test('a reset ends every session, and its link works once', async () => {
    const { b, email } = await signUp();
    await browser().post('/v1/auth/password/forgot', { email });
    const token = linkToken(await mailTo(email, /Reset your/));
    const reset = () =>
      browser().post('/v1/auth/password/reset', { token, password: 'a brand new password' });
    expect((await reset()).status).toBe(200);
    expect((await reset()).body).toMatchObject({ code: 'invalid_link' });
    expect((await b.get('/v1/me')).status).toBe(401);
    expect((await login(browser(), email)).status).toBe(401);
    expect((await login(browser(), email, 'a brand new password')).status).toBe(200);
    await mailTo(email, /was changed/);
  });

  test('asking for a reset tells nobody whether an address is registered', async () => {
    const [{ email }, unknown] = [await signUp(), newEmail()];
    const [known, other] = await Promise.all(
      [email, unknown].map((address) => browser().post('/v1/auth/password/forgot', { email: address })),
    );
    expect([other?.status, other?.body]).toEqual([known?.status, known?.body]);
    expect(await count('identity.users WHERE email = $1', [unknown])).toBe(0);
  });

  test('one that was saved with weaker settings is saved again at the next sign-in', async () => {
    const { email, userId } = await signUp();
    const weak = await hash(goodPassword, { memoryCost: 4096, timeCost: 1, parallelism: 1 });
    await admin.query('UPDATE identity.password_credentials SET password_hash = $2 WHERE user_id = $1', [
      userId,
      weak,
    ]);
    // The second time with what the first one saved.
    for (let i = 0; i < 2; i++) expect((await login(browser(), email)).status).toBe(200);
    const saved = `identity.password_credentials WHERE user_id = $1 AND password_hash LIKE '%$m=19456,t=2,p=1$%'`;
    expect(await count(saved, [userId])).toBe(1);
  });

  test('a reset link cannot finish a registration', async () => {
    const { email } = await signUp();
    await browser().post('/v1/auth/password/forgot', { email });
    const token = linkToken(await mailTo(email, /Reset your/));
    const answer = await browser().post('/v1/auth/register/complete', {
      token,
      displayName: 'X',
      password: goodPassword,
    });
    expect(answer.body).toMatchObject({ code: 'invalid_link' });
  });

  test('changing one needs recent proof and ends other sessions', async () => {
    const { b, email, userId } = await signUp();
    const other = browser();
    await login(other, email);
    await age(userId);
    const change = () => b.send('PUT', '/v1/me/password', { password: 'a brand new password' });
    expect((await change()).body).toMatchObject({ code: 'reauthentication_required' });
    expect((await b.post('/v1/me/reauthenticate', { password: 'wrong password' })).status).toBe(401);
    expect((await b.post('/v1/me/reauthenticate', { password: goodPassword })).status).toBe(200);
    expect((await change()).status).toBe(200);
    expect((await other.get('/v1/me')).status).toBe(401);
    expect((await b.get('/v1/me')).status).toBe(200);
  });
});

describe('two-step sign-in', () => {
  test('is asked for after the password, and each code works once', async () => {
    const { b, email } = await signUp();
    const { code } = await turnOnMfa(b);
    const c = browser();
    expect((await login(c, email)).body).toEqual({ status: 'mfa_required' });
    expect(c.cookies.has('refresh')).toBe(false);
    expect((await c.post('/v1/auth/login/mfa', { code: code(5) })).status).toBe(401);
    const current = code();
    expect((await c.post('/v1/auth/login/mfa', { code: current })).status).toBe(200);
    expect((await c.get('/v1/me')).body).toMatchObject({ mfaEnabled: true, recoveryCodesLeft: 10 });

    const shoulderSurfer = browser();
    await login(shoulderSurfer, email);
    expect((await shoulderSurfer.post('/v1/auth/login/mfa', { code: current })).status).toBe(401);
  });

  test('cannot be skipped by inventing or changing the cookie between the steps', async () => {
    const { b, email } = await signUp();
    const { code } = await turnOnMfa(b);
    const c = browser();
    await login(c, email);
    const cookie = c.cookies.get('mfa');
    if (!cookie) throw new Error('no cookie');
    c.cookies.set('mfa', { ...cookie, value: `${cookie.value.slice(0, -2)}AA` });
    expect((await c.post('/v1/auth/login/mfa', { code: code() })).body).toMatchObject({
      code: 'unauthenticated',
    });
    expect((await browser().post('/v1/auth/login/mfa', { code: code() })).status).toBe(401);
  });

  test('codes cannot be guessed, even from many browsers', async () => {
    const { b, email } = await signUp();
    const { code } = await turnOnMfa(b);
    const browsers = Array.from({ length: 12 }, browser);
    // One after another, because the password step has a limit of its own.
    for (const c of browsers) expect((await login(c, email)).body).toEqual({ status: 'mfa_required' });
    const answers = await Promise.all(browsers.map((c) => c.post('/v1/auth/login/mfa', { code: code(9) })));
    const codes = answers.map((answer) => (answer.body as { code: string }).code);
    expect(codes.filter((value) => value === 'invalid_credentials')).toHaveLength(5);
    expect(codes.filter((value) => value === 'rate_limited')).toHaveLength(7);
  });

  test('a recovery code works once', async () => {
    const { b, email } = await signUp();
    const { recoveryCodes } = await turnOnMfa(b);
    const use = async () => {
      const c = browser();
      await login(c, email);
      return (await c.post('/v1/auth/login/mfa', { code: recoveryCodes[0]?.toUpperCase() })).status;
    };
    expect(await use()).toBe(200);
    expect(await use()).toBe(401);
    expect((await b.get('/v1/me')).body.recoveryCodesLeft).toBe(9);
  });

  test('new recovery codes need recent proof, and end the old ones', async () => {
    const { b, email, userId } = await signUp();
    const renew = () => b.post('/v1/me/mfa/recovery-codes');
    expect((await renew()).body).toMatchObject({ code: 'rule_violated' });
    const { recoveryCodes: old } = await turnOnMfa(b);
    await age(userId);
    expect((await renew()).body).toMatchObject({ code: 'reauthentication_required' });
    expect((await b.post('/v1/me/reauthenticate', { code: old[0] })).status).toBe(200);
    const { recoveryCodes } = (await renew()).body as { recoveryCodes: string[] };
    expect(new Set([...old, ...recoveryCodes]).size).toBe(20);
    const c = browser();
    await login(c, email);
    expect((await c.post('/v1/auth/login/mfa', { code: old[1] })).status).toBe(401);
    expect((await c.post('/v1/auth/login/mfa', { code: recoveryCodes[0] })).status).toBe(200);
  });

  test('a trusted browser skips it, but not for sensitive changes', async () => {
    const { b, email } = await signUp();
    const { code, recoveryCodes } = await turnOnMfa(b);
    const c = browser();
    await login(c, email);
    await c.post('/v1/auth/login/mfa', { code: code(), trustDevice: true });
    expect((await login(c, email)).body).toMatchObject({ status: 'signed_in' });
    expect((await c.send('DELETE', '/v1/me/mfa/totp')).body).toMatchObject({
      code: 'reauthentication_required',
    });
    // A password alone is not enough once two-step sign-in is on.
    expect((await c.post('/v1/me/reauthenticate', { password: goodPassword })).status).toBe(401);
    expect((await c.post('/v1/me/reauthenticate', { code: recoveryCodes[1] })).status).toBe(200);
    expect((await c.send('DELETE', '/v1/me/mfa/totp')).status).toBe(200);
    expect((await login(browser(), email)).body).toMatchObject({ status: 'signed_in' });
    await mailTo(email, /Two-step sign-in is off/);
  });

  test('an unfinished setup changes nothing, and a second setup is refused', async () => {
    const { b, email } = await signUp();
    await b.post('/v1/me/mfa/totp');
    expect((await b.post('/v1/me/mfa/totp/confirm', { code: '000000' })).status).toBe(401);
    expect((await login(browser(), email)).body).toMatchObject({ status: 'signed_in' });
    await turnOnMfa(b);
    expect((await b.post('/v1/me/mfa/totp')).status).toBe(409);
  });

  test('the secret is encrypted in the database', async () => {
    const { b, userId } = await signUp();
    const { secret } = (await b.post('/v1/me/mfa/totp')).body as { secret: string };
    const { rows } = await admin.query<{ secret_ciphertext: Buffer }>(
      'SELECT secret_ciphertext FROM identity.mfa_factors WHERE user_id = $1',
      [userId],
    );
    expect(rows[0]?.secret_ciphertext.includes(decode32(secret))).toBe(false);
  });
});

describe('Google and GitHub', () => {
  test('are offered only where they are set up', async () => {
    expect((await browser().get('/v1/auth/options')).body).toEqual({ oauth: ['google', 'github'] });
    const without = await startApi({ GOOGLE_CLIENT_ID: '', GITHUB_CLIENT_SECRET: '' });
    expect((await new Browser(without).get('/v1/auth/options')).body).toEqual({ oauth: [] });
  });

  const google = generateKeyPairSync('rsa', { modulusLength: 2048 });
  let person: { sub: string; email: string; email_verified: boolean; name: string };

  beforeAll(async () => {
    const jwk = { ...(await exportJWK(google.publicKey)), kid: 'g1', alg: 'RS256', use: 'sig' };
    outside.set('www.googleapis.com', () => Response.json({ keys: [jwk] }));
  });

  /** Plays Google's part: checks what a real server would, then signs the person in. */
  const googleAnswers = (location: string, change: JWTPayload = {}) => {
    const asked = new URL(location).searchParams;
    expect(asked.get('redirect_uri')).toBe(`${baseEnv.API_URL}/v1/auth/oauth/google/callback`);
    outside.set('oauth2.googleapis.com', async (request) => {
      const form = new URLSearchParams(await request.text());
      const challenge = createHash('sha256')
        .update(form.get('code_verifier') ?? '')
        .digest('base64url');
      if (challenge !== asked.get('code_challenge') || form.get('client_secret') !== 'google-secret')
        return new Response('', { status: 400 });
      const id_token = await new SignJWT({
        ...person,
        nonce: asked.get('nonce') ?? '',
        iss: 'https://accounts.google.com',
        aud: 'google-client',
        ...change,
      })
        .setProtectedHeader({ alg: 'RS256', kid: 'g1' })
        .setIssuedAt()
        .setExpirationTime('5m')
        .sign(google.privateKey);
      return Response.json({ id_token });
    });
    return asked.get('state') ?? '';
  };
  const comeBack = async (b: Browser, state: string, provider = 'google') => {
    b.origin = null; // a plain page load sends none
    const answer = await b.get(`/v1/auth/oauth/${provider}/callback?code=abc&state=${state}`);
    b.origin = webUrl;
    expect(answer.status).toBe(302);
    return String(answer.headers['location']);
  };
  const withGoogle = async (b: Browser, change?: JWTPayload) => {
    const start = await b.get('/v1/auth/oauth/google');
    expect(start.status).toBe(302);
    return await comeBack(b, googleAnswers(String(start.headers['location']), change));
  };
  beforeEach(() => {
    person = { sub: randomUUID(), email: newEmail('g'), email_verified: true, name: 'Grace' };
  });

  test('a new person gets an account, and the same one next time', async () => {
    const b = browser();
    expect(await withGoogle(b)).toBe(`${webUrl}/auth/callback?status=signed_in`);
    await b.post('/v1/auth/refresh');
    const { body } = await b.get('/v1/me');
    expect(body).toMatchObject({
      email: person.email,
      displayName: 'Grace',
      hasPassword: false,
      identities: ['google'],
    });
    const again = browser();
    person.email = newEmail('renamed');
    await withGoogle(again);
    await again.post('/v1/auth/refresh');
    expect((await again.get('/v1/me')).body.id).toBe(body.id);
  });

  test('an existing account is never taken over by a matching email', async () => {
    const { b, email } = await signUp();
    person.email = email;
    expect(await withGoogle(browser())).toContain('code=account_exists');
    // Its owner can add Google after signing in.
    const { url } = (await b.post('/v1/me/identities/google')).body as { url: string };
    expect(await comeBack(b, googleAnswers(url))).toContain('status=linked');
    expect(await withGoogle(browser())).toContain('status=signed_in');
    await mailTo(email, /new way to sign in/);
  });

  test('an unverified email is refused', async () => {
    person.email_verified = false;
    expect(await withGoogle(browser())).toContain('code=email_not_verified');
  });

  test('a callback that this browser did not start is refused', async () => {
    const attacker = browser();
    const start = await attacker.get('/v1/auth/oauth/google');
    const state = googleAnswers(String(start.headers['location']));
    const victim = browser();
    expect(await comeBack(victim, state)).toContain('code=failed');
    await victim.get('/v1/auth/oauth/google');
    expect(await comeBack(victim, state)).toContain('code=failed');
    expect(await comeBack(victim, '%F0%9F%98%80')).toContain('code=failed');
    expect(victim.cookies.has('refresh')).toBe(false);
  });

  test('a token meant for another app or another sign-in is refused', async () => {
    expect(await withGoogle(browser(), { nonce: 'other' })).toContain('code=failed');
    expect(await withGoogle(browser(), { aud: 'other' })).toContain('code=failed');
    const { privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 });
    const b = browser();
    const start = await b.get('/v1/auth/oauth/google');
    const asked = new URL(String(start.headers['location'])).searchParams;
    outside.set('oauth2.googleapis.com', async () =>
      Response.json({
        id_token: await new SignJWT({ ...person, nonce: asked.get('nonce') ?? '' })
          .setProtectedHeader({ alg: 'RS256', kid: 'g1' })
          .setIssuer('https://accounts.google.com')
          .setAudience('google-client')
          .setExpirationTime('5m')
          .sign(privateKey),
      }),
    );
    expect(await comeBack(b, asked.get('state') ?? '')).toContain('code=failed');
  });

  test('two-step sign-in still applies', async () => {
    const b = browser();
    await withGoogle(b);
    await b.post('/v1/auth/refresh');
    const { code } = await turnOnMfa(b);
    const c = browser();
    expect(await withGoogle(c)).toContain('status=mfa_required');
    expect(c.cookies.has('refresh')).toBe(false);
    expect((await c.post('/v1/auth/login/mfa', { code: code() })).status).toBe(200);
  });

  test('the last way to sign in cannot be removed', async () => {
    const b = browser();
    await withGoogle(b);
    await b.post('/v1/auth/refresh');
    const unlink = () => b.send('DELETE', '/v1/me/identities/google');
    expect((await unlink()).body).toMatchObject({ code: 'rule_violated' });
    await b.send('PUT', '/v1/me/password', { password: goodPassword });
    expect((await unlink()).status).toBe(200);
    expect((await login(browser(), person.email)).status).toBe(200);
  });

  test('GitHub uses the verified primary address and the numeric ID', async () => {
    const id = Math.floor(Math.random() * 1e9);
    outside.set('github.com/login/oauth/access_token', () => Response.json({ access_token: 'gh' }));
    outside.set('api.github.com/user', () => Response.json({ id, login: 'ann', name: null }));
    const emails = [
      { email: newEmail('second'), primary: false, verified: true },
      { email: newEmail('first'), primary: true, verified: false },
    ];
    outside.set('api.github.com/user/emails', () => Response.json(emails));
    const go = async (b: Browser) => {
      const start = await b.get('/v1/auth/oauth/github');
      return await comeBack(
        b,
        new URL(String(start.headers['location'])).searchParams.get('state') ?? '',
        'github',
      );
    };
    expect(await go(browser())).toContain('code=email_not_verified');
    if (emails[1]) emails[1].verified = true;
    const b = browser();
    expect(await go(b)).toContain('status=signed_in');
    const { rows } = await admin.query<{ subject: string }>(
      'SELECT subject FROM identity.external_identities WHERE email = $1',
      [emails[1]?.email],
    );
    expect(rows).toEqual([{ subject: String(id) }]);
  });
});

test('without the cache, signing in, limits and signing out still work', async () => {
  const { email } = await signUp();
  const degraded = await startApi({ REDIS_CACHE_URL: 'redis://127.0.0.1:1' });
  const b = new Browser(degraded);
  expect((await login(b, email)).status).toBe(200);
  expect((await b.get('/v1/me')).status).toBe(200);
  await b.post('/v1/auth/logout');
  expect((await b.get('/v1/me')).status).toBe(401);
  const statuses: number[] = [];
  for (let i = 0; i < 5; i++)
    statuses.push((await login(new Browser(degraded), email, 'wrong password')).status);
  expect(statuses).toEqual([401, 401, 401, 429, 429]);
});

test('abandoned registrations and old sessions are cleaned up, active ones are not', async () => {
  const { b, userId } = await signUp();
  const [abandoned, recent] = [newEmail(), newEmail()];
  await admin.query(
    `INSERT INTO identity.users (email, display_name, created_at) VALUES ($1, 'x', now() - interval '31 days'), ($2, 'x', now())`,
    [abandoned, recent],
  );
  const old = await admin.query<{ id: string }>(
    `INSERT INTO identity.sessions (user_id, expires_at) VALUES ($1, now() - interval '31 days') RETURNING id`,
    [userId],
  );
  await worker.get(CleanUpIdentity).run();
  expect(await count('identity.users WHERE email = $1', [abandoned])).toBe(0);
  expect(await count('identity.users WHERE email = $1', [recent])).toBe(1);
  expect(await count('identity.sessions WHERE id = $1', [old.rows[0]?.id])).toBe(0);
  expect((await b.get('/v1/me')).status).toBe(200);
});
