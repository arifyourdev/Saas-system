import { randomBytes } from 'node:crypto';

import { describe, expect, test } from 'vitest';

import { Keyring } from '../../src/platform/crypto/keyring.js';
import { addressGroup } from '../../src/modules/identity/application/sign-in.js';
import { deviceName } from '../../src/modules/identity/domain/device-name.js';
import { base32, matchTotp, totpCode } from '../../src/modules/identity/domain/totp.js';

describe('authenticator codes', () => {
  // RFC 6238, appendix B, shortened from eight digits to six.
  const secret = Buffer.from('12345678901234567890');
  test.each([
    [59, '287082'],
    [1111111109, '081804'],
    [1234567890, '005924'],
    [20000000000, '353130'],
  ])('at %i seconds', (seconds, code) => {
    expect(totpCode(secret, Math.floor(seconds / 30))).toBe(code);
  });

  test('allows one step of clock difference, not two', () => {
    const now = 1_800_000_000_000;
    const step = now / 30_000;
    expect([-2, -1, 0, 1, 2].map((drift) => matchTotp(secret, totpCode(secret, step + drift), now))).toEqual([
      null,
      step - 1,
      step,
      step + 1,
      null,
    ]);
  });

  test('base32 matches RFC 4648', () => {
    expect(base32(Buffer.from('foobar'))).toBe('MZXW6YTBOI');
  });
});

describe('keyring', () => {
  const [old, fresh] = ['old', 'new'].map((id) => ({ id, secret: randomBytes(32) })) as [never, never];
  const before = new Keyring([old]);
  const rotated = new Keyring([fresh, old]);

  test('reads old values after rotation and uses the new key for new ones', () => {
    const { keyId, ciphertext } = before.encrypt('totp-secret', Buffer.from('x'), 'user-1');
    expect(rotated.decrypt('totp-secret', keyId, ciphertext, 'user-1').toString()).toBe('x');
    expect(rotated.encrypt('totp-secret', Buffer.from('x'), 'user-1').keyId).toBe('new');
    expect(rotated.macs('email-link', 'm')[1]).toEqual(before.macs('email-link', 'm')[0]);
  });

  test('refuses a value moved to another user, used for another purpose, or changed', () => {
    const { keyId, ciphertext } = before.encrypt('totp-secret', Buffer.from('x'), 'user-1');
    expect(() => before.decrypt('totp-secret', keyId, ciphertext, 'user-2')).toThrow();
    expect(() => before.decrypt('cookie', keyId, ciphertext, 'user-1')).toThrow();
    ciphertext[20] = (ciphertext[20] ?? 0) ^ 1;
    expect(() => before.decrypt('totp-secret', keyId, ciphertext, 'user-1')).toThrow();
  });

  test('finds a link again after rotation, and says so when it holds the wrong key', () => {
    const { token, hash } = before.linkToken('invitation', 'id-1');
    expect(rotated.findLinkToken('invitation', 'id-1', hash)).toBe(token);
    expect(() => rotated.findLinkToken('email-link', 'id-1', hash)).toThrow('APP_SECRET_KEYS');
    expect(() => new Keyring([fresh]).findLinkToken('invitation', 'id-1', hash)).toThrow('APP_SECRET_KEYS');
  });

  test('sealed values expire and belong to one kind of cookie', () => {
    const sealed = before.seal({ a: 1 }, 'mfa', 60);
    expect(before.unseal(sealed, 'mfa')).toEqual({ a: 1 });
    expect(before.unseal(sealed, 'oauth')).toBeNull();
    expect(before.unseal(before.seal({ a: 1 }, 'mfa', -1), 'mfa')).toBeNull();
    expect(before.unseal('nonsense', 'mfa')).toBeNull();
  });
});

test.each([
  ['203.0.113.9', '203.0.113.9'],
  ['2001:db8:1:2:aaaa::1', '2001:db8:1:2'],
  ['2001:db8:1:2:ffff:1:2:3', '2001:db8:1:2'],
  ['2001:db8::1', '2001:db8:0:0'],
  ['::1', '0:0:0:0'],
  ['::ffff:203.0.113.9', '::ffff:203.0.113.9'],
])('addresses are counted by network: %s', (ip, group) => {
  expect(addressGroup(ip)).toBe(group);
});

test.each([
  ['Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0 Safari/537.36 Edg/140.0', 'Edge on Windows'],
  ['Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) Version/19.0 Safari/604.1', 'Safari on iPhone'],
  ['Mozilla/5.0 (Linux; Android 16) Chrome/140.0 Mobile Safari/537.36', 'Chrome on Android'],
  [null, 'Unknown device'],
])('names a device: %s', (agent, name) => {
  expect(deviceName(agent)).toBe(name);
});
