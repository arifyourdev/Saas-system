import { generateKeyPairSync, randomBytes } from 'node:crypto';

import { describe, expect, test } from 'vitest';

import { loadApiConfig, loadRealtimeConfig, loadWorkerConfig } from '../../src/platform/config/config.js';

const signing = generateKeyPairSync('ed25519')
  .privateKey.export({ format: 'der', type: 'pkcs8' })
  .toString('base64');
const valid = {
  NODE_ENV: 'test',
  DATABASE_URL_CORE: 'postgres://app_core:hunter2@db/saas',
  DATABASE_URL_IDENTITY: 'postgres://app_identity:hunter2@db/saas',
  REDIS_CACHE_URL: 'redis://cache',
  API_URL: 'https://api.example',
  WEB_URL: 'https://app.example',
  APP_SECRET_KEYS: `k1:${randomBytes(32).toString('base64')}`,
  AUTH_SIGNING_KEYS: `k1:${signing}`,
  STORAGE_REGION: 'eu-central-1',
  STORAGE_UPLOADS_BUCKET: 'uploads',
  STORAGE_FILES_BUCKET: 'files',
};

test('applies defaults, and reads an empty value as not set', () => {
  expect(loadApiConfig({ ...valid, PORT: '' })).toMatchObject({
    PORT: 3000,
    CORS_ORIGINS: [],
    TRUSTED_PROXY_HOPS: 0,
  });
});

test('names every problem at once but never shows a value', () => {
  const load = () => loadWorkerConfig({ ...valid, DATABASE_URL_SYSTEM: 'mysql://root:hunter2@db' });
  expect(load).toThrow(/DATABASE_URL_SYSTEM.*REDIS_QUEUE_URL/);
  expect(load).not.toThrow(/hunter2/);
});

test.each(['*', 'https://ok.example,*', 'https://ok.example/path'])(
  'refuses the origin %s',
  (CORS_ORIGINS) => {
    expect(() => loadApiConfig({ ...valid, CORS_ORIGINS })).toThrow(/CORS_ORIGINS/);
  },
);

test.each([
  ['too short', 'APP_SECRET_KEYS', 'k1:c2hvcnQ='],
  ['no id', 'APP_SECRET_KEYS', randomBytes(32).toString('base64')],
  ['repeated id', 'APP_SECRET_KEYS', `${valid.APP_SECRET_KEYS},${valid.APP_SECRET_KEYS}`],
  ['not a signing key', 'AUTH_SIGNING_KEYS', valid.APP_SECRET_KEYS],
])('refuses a key that is %s, without showing it', (_name, variable, value) => {
  const load = () => loadApiConfig({ ...valid, [variable]: value });
  expect(load).toThrow(variable);
  expect(load).not.toThrow(value);
});

test('the realtime process needs no secrets, and drops those it is given', () => {
  const config = loadRealtimeConfig({ ...valid, AUTH_KEYS_URL: 'http://api:3000/.well-known/jwks.json' });
  expect(Object.keys(config).sort()).toEqual([
    ...['API_URL', 'AUTH_KEYS_URL', 'CORS_ORIGINS', 'DATABASE_POOL_SIZE', 'DATABASE_URL_CORE', 'LOG_LEVEL'],
    ...['NODE_ENV', 'REALTIME_PORT', 'REDIS_CACHE_URL'],
  ]);
});

describe('payments', () => {
  const stripe = { STRIPE_SECRET_KEY: 'sk_test_abc', STRIPE_WEBHOOK_SECRETS: 'whsec_a' };

  test('are off by default, and need both secrets in the API', () => {
    expect(loadApiConfig(valid)).toMatchObject({ STRIPE_AUTOMATIC_TAX: false });
    expect(loadApiConfig({ ...valid, ...stripe }).STRIPE_WEBHOOK_SECRETS).toEqual(['whsec_a']);
    for (const missing of Object.keys(stripe)) {
      expect(() => loadApiConfig({ ...valid, ...stripe, [missing]: '' })).toThrow(/STRIPE_WEBHOOK_SECRETS/);
    }
  });

  test('accept two webhook secrets while one is being replaced, and nothing that is not a secret', () => {
    const load = (STRIPE_WEBHOOK_SECRETS: string) =>
      loadApiConfig({ ...valid, ...stripe, STRIPE_WEBHOOK_SECRETS });
    expect(load('whsec_a,whsec_b').STRIPE_WEBHOOK_SECRETS).toEqual(['whsec_a', 'whsec_b']);
    expect(() => load('sk_test_abc')).toThrow(/STRIPE_WEBHOOK_SECRETS/);
    expect(() => loadApiConfig({ ...valid, ...stripe, STRIPE_SECRET_KEY: 'pk_test_abc' })).toThrow(
      /STRIPE_SECRET_KEY/,
    );
  });

  test('never send the key to another address in production', () => {
    const elsewhere = { ...valid, ...stripe, STRIPE_API_URL: 'http://127.0.0.1:1234' };
    expect(loadApiConfig(elsewhere).STRIPE_API_URL).toBe('http://127.0.0.1:1234');
    expect(() => loadApiConfig({ ...elsewhere, NODE_ENV: 'production' })).toThrow(/STRIPE_API_URL/);
    const worker = {
      ...{ ...elsewhere, NODE_ENV: 'production', DATABASE_URL_SYSTEM: 'postgres://x@db/saas' },
      ...{ REDIS_QUEUE_URL: 'redis://q', SMTP_URL: 'smtp://m', MAIL_FROM: 'a@b.example' },
      SCANNER_URL: 'tcp://scanner:3310',
    };
    expect(() => loadWorkerConfig(worker)).toThrow(/STRIPE_API_URL/);
    expect(() => loadWorkerConfig({ ...worker, STRIPE_API_URL: '' })).not.toThrow();
  });
});

test('refuses half a storage key, and one bucket for scanned and unscanned files', () => {
  expect(() => loadApiConfig({ ...valid, STORAGE_ACCESS_KEY_ID: 'id' })).toThrow(/STORAGE_SECRET_ACCESS_KEY/);
  expect(() => loadApiConfig({ ...valid, STORAGE_FILES_BUCKET: 'uploads' })).toThrow(/STORAGE_FILES_BUCKET/);
});
