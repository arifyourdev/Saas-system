import { execFile } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { promisify } from 'node:util';

import type { TestProject } from 'vitest/node';

import { FakeAi } from './fake-ai.js';
import { FakeStripe, stripeKey } from './fake-stripe.js';

const run = promisify(execFile);
const compose = (...args: string[]) =>
  run(
    'docker',
    [
      'compose',
      ...['-f', 'infra/compose/compose.yaml', '-f', 'infra/compose/compose.integration.yaml'],
      ...args,
    ],
    // The same as in apps/web/e2e/stack.ts, or each would replace the storage of the other.
    { env: { ...process.env, CORS_ORIGINS: 'http://localhost:3100,http://localhost:3110' } },
  );

const urls = {
  admin: 'postgres://postgres:local-admin@127.0.0.1:54321/saas',
  core: 'postgres://app_core:local-core@127.0.0.1:64321/saas',
  identity: 'postgres://app_identity:local-identity@127.0.0.1:64321/saas',
  system: 'postgres://app_system:local-system@127.0.0.1:64321/saas',
  queue: 'redis://127.0.0.1:63791',
  cache: 'redis://127.0.0.1:63801',
  smtp: 'smtp://127.0.0.1:1026',
  mailbox: 'http://127.0.0.1:8026',
  storage: 'http://127.0.0.1:8334',
  scanner: 'tcp://127.0.0.1:3311',
  /** Ours, which remembers, and Stripe's own, which is strict. */
  payments: '',
  stripeMock: 'http://127.0.0.1:12112',
  /** Stands in for the AI service. */
  ai: '',
};

/** Shared by every test file, because the worker of one may send the emails of another. */
const keys = {
  APP_SECRET_KEYS: `test1:${randomBytes(32).toString('base64')}`,
  AUTH_SIGNING_KEYS: `test1:${generateKeyPairSync('ed25519').privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')}`,
  STRIPE_SECRET_KEY: stripeKey,
  AI_SERVICE_SECRETS: randomBytes(32).toString('hex'),
  STRIPE_WEBHOOK_SECRETS: `whsec_${randomBytes(24).toString('hex')}`,
};

declare module 'vitest' {
  interface ProvidedContext {
    keys: typeof keys;
    urls: typeof urls;
  }
}

/**
 * Starts real PostgreSQL, PgBouncer, Redis, S3-compatible storage and ClamAV, in memory. Set KEEP_TEST_ENV=1 to leave them running, which
 * makes the next run start in about a second.
 */
export default async function setup(project: TestProject): Promise<() => Promise<void>> {
  await compose(
    ...['up', '-d', '--wait', 'postgres', 'pgbouncer', 'redis-queue', 'redis-cache', 'mail'],
    ...['storage', 'clamav', 'stripe-mock'],
  );
  await Promise.all([compose('run', '--rm', 'migrate'), compose('run', '--rm', 'storage-setup')]);
  const payments = new FakeStripe();
  const ai = new FakeAi(keys.AI_SERVICE_SECRETS);
  project.provide('keys', keys);
  project.provide('urls', { ...urls, payments: await payments.start(), ai: await ai.start() });
  return async () => {
    payments.stop();
    ai.stop();
    if (!process.env['KEEP_TEST_ENV']) await compose('down', '-v');
  };
}
