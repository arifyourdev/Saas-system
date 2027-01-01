import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { generateKeyPairSync, randomBytes } from 'node:crypto';
import { cpSync, mkdirSync, openSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);
const root = join(import.meta.dirname, '../../..');
const web = join(root, 'apps/web');

/** Not the ports of `pnpm dev`, so that both can run on one computer. */
export const urls = {
  web: 'http://localhost:3110',
  api: 'http://localhost:3010',
  realtime: 'http://localhost:3012',
  mailbox: 'http://localhost:8026',
  storage: 'http://localhost:8334',
};

const secret = () => `e2e:${randomBytes(32).toString('base64')}`;
const signingKey = () =>
  `e2e:${generateKeyPairSync('ed25519').privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')}`;

const aiSecret = randomBytes(32).toString('base64');
const environment = (): Record<string, string> => ({
  NODE_ENV: 'test',
  LOG_LEVEL: 'warn',
  DATABASE_URL_CORE: 'postgres://app_core:local-core@127.0.0.1:64321/saas',
  DATABASE_URL_IDENTITY: 'postgres://app_identity:local-identity@127.0.0.1:64321/saas',
  DATABASE_URL_SYSTEM: 'postgres://app_system:local-system@127.0.0.1:64321/saas',
  REDIS_CACHE_URL: 'redis://127.0.0.1:63801',
  REDIS_QUEUE_URL: 'redis://127.0.0.1:63791',
  SMTP_URL: 'smtp://127.0.0.1:1026',
  MAIL_FROM: 'SaaS <no-reply@saas.example>',
  STORAGE_REGION: 'us-east-1',
  STORAGE_URL: 'http://127.0.0.1:8334',
  STORAGE_PUBLIC_URL: urls.storage,
  STORAGE_ACCESS_KEY_ID: 'local-files',
  STORAGE_SECRET_ACCESS_KEY: 'local-files',
  STORAGE_UPLOADS_BUCKET: 'saas-uploads',
  STORAGE_FILES_BUCKET: 'saas-files',
  SCANNER_URL: 'tcp://127.0.0.1:3311',
  AI_URL: 'http://127.0.0.1:8001',
  AI_SERVICE_SECRETS: aiSecret,
  APP_SECRET_KEYS: secret(),
  AUTH_SIGNING_KEYS: signingKey(),
  AUTH_KEYS_URL: `${urls.api}/.well-known/jwks.json`,
  API_URL: urls.api,
  REALTIME_URL: urls.realtime,
  WEB_URL: urls.web,
  CORS_ORIGINS: urls.web,
  PORT: '3010',
  WORKER_PORT: '3011',
  REALTIME_PORT: '3012',
  RATE_LIMIT_PER_MINUTE: '100000',
  USER_RATE_LIMIT_PER_MINUTE: '100000',
  // Each test has an address of its own, or together they would reach the limit for signing in.
  TRUSTED_PROXY_HOPS: '1',
});

const compose = (...args: string[]) =>
  run(
    'docker',
    [
      'compose',
      ...['compose.yaml', 'compose.integration.yaml', 'compose.demo.yaml'].flatMap((file) => [
        '-f',
        `infra/compose/${file}`,
      ]),
      ...['--profile', 'ai', ...args],
    ],
    {
      cwd: root,
      env: {
        ...process.env,
        CORS_ORIGINS: `http://localhost:3100,${urls.web}`,
        AI_SERVICE_SECRETS: aiSecret,
      },
    },
  );

/** As the administrator of the database, for what nobody can do through the API. */
export async function administer(statement: string): Promise<void> {
  await compose('exec', '-T', 'postgres', 'psql', '-U', 'postgres', '-d', 'saas', '-qc', statement);
  // Otherwise the servers would go on with what they remember, for up to a minute.
  await compose('exec', '-T', 'redis-cache', 'redis-cli', 'flushall');
}

/** Everything the product consists of, as it runs in production, with data that lives in memory. */
export async function startStack({ dev = false } = {}): Promise<() => Promise<void>> {
  await compose(
    ...[
      'up',
      '-d',
      '--wait',
      'postgres',
      'pgbouncer',
      'redis-queue',
      'redis-cache',
      'mail',
      'storage',
      'clamav',
    ],
  );
  await Promise.all([compose('run', '--rm', 'migrate'), compose('run', '--rm', 'storage-setup')]);
  // An earlier run may have used up what one address is allowed, such as emails per hour.
  await compose('exec', '-T', 'redis-cache', 'redis-cli', 'flushall');
  // The real AI service, with fixed rules in place of the model.
  await compose('up', '-d', '--build', '--wait', 'ai', 'ai-worker', 'ai-demo');

  const env = environment();
  const children: ChildProcess[] = [];
  const start = (name: string, cwd: string, args: string[], extra: Record<string, string> = {}) => {
    // Missing on a fresh checkout, and Playwright empties it at the start.
    mkdirSync(join(web, 'test-results'), { recursive: true });
    const log = openSync(join(web, `test-results/${name}.log`), 'w');
    const child = spawn(process.execPath, args, {
      cwd,
      env: { ...process.env, ...env, ...extra },
      stdio: ['ignore', log, log],
    });
    child.once('exit', (code) => {
      if (code) console.error(`${name} stopped with code ${code}. See apps/web/test-results/${name}.log`);
    });
    children.push(child);
  };
  const core = join(root, 'apps/core');
  start('api', core, ['dist/main-api.js']);
  start('worker', core, ['dist/main-worker.js']);
  start('realtime', core, ['dist/main-realtime.js']);
  if (dev) {
    start('web', web, ['node_modules/next/dist/bin/next', 'dev', '--port', '3110'], {
      NODE_ENV: 'development',
    });
  } else {
    // The same files that the container image has.
    const standalone = join(web, '.next/standalone/apps/web');
    cpSync(join(web, '.next/static'), join(standalone, '.next/static'), { recursive: true });
    start('web', standalone, ['server.js'], { NODE_ENV: 'production', PORT: '3110' });
  }

  await Promise.all(
    [
      `${urls.api}/health/ready`,
      `${urls.realtime}/health/ready`,
      'http://localhost:3011/health/ready',
      `${urls.web}/health`,
    ].map(untilReady),
  );
  return async () => {
    for (const child of children) child.kill();
    if (!process.env['KEEP_TEST_ENV']) await compose('down', '-v');
  };
}

async function untilReady(url: string): Promise<void> {
  for (let attempt = 0; attempt < 240; attempt++) {
    const response = await fetch(url).catch(() => null);
    if (response?.ok) return;
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`${url} did not get ready in a minute`);
}

// `node e2e/stack.ts` keeps it running, for looking at it. With --dev the web app changes while you edit it.
if (import.meta.main) {
  const stop = await startStack({ dev: process.argv.includes('--dev') });
  console.log(`Ready at ${urls.web}. Emails: ${urls.mailbox}. Stop with Ctrl+C.`);
  process.once('SIGINT', () => void stop().then(() => process.exit()));
}
