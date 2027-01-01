import { generateKeyPairSync, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { connect, createServer, type AddressInfo, type Socket } from 'node:net';

import type { DynamicModule, Type } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { FastifyAdapter, type NestFastifyApplication } from '@nestjs/platform-fastify';
import pg from 'pg';
import { afterAll, inject, vi } from 'vitest';

import { ApiModule } from '../../src/api.module.js';
import { LiveAdapter } from '../../src/modules/realtime/index.js';
import { Cache } from '../../src/platform/cache/cache.js';
import { loadApiConfig, loadRealtimeConfig, loadWorkerConfig } from '../../src/platform/config/config.js';
import { CoreDb } from '../../src/platform/database/core-db.js';
import type { PoolOptions } from '../../src/platform/database/transaction.js';
import { AccessTokens } from '../../src/modules/identity/infrastructure/access-tokens.js';
import { createApiApp } from '../../src/platform/http/api-app.js';
import { createLogger } from '../../src/platform/logging/logger.js';
import { connectRedis } from '../../src/platform/queue/redis.js';
import { RealtimeModule } from '../../src/realtime.module.js';
import { WorkerModule } from '../../src/worker.module.js';

export const urls = inject('urls');
export const logger = createLogger('test', process.env['LOG_LEVEL'] ?? 'silent');

/** Superuser connection for arranging and checking. It bypasses row-level security, so never test with it. */
export const admin = new pg.Pool({ connectionString: urls.admin, max: 3 });

const closing: (() => unknown)[] = [];
/** Stops something when the file is done. Vitest ignores an afterAll that is called from within a hook or test. */
const atEnd = (close: () => unknown): void => void closing.push(close);
afterAll(async () => {
  for (const close of closing.reverse()) await close();
  await admin.end();
});

export function openCoreDb(size = 5, options: Partial<PoolOptions> = {}): CoreDb {
  const db = new CoreDb({ url: urls.core, size, logger, ...options });
  atEnd(() => db.onApplicationShutdown());
  return db;
}

/**
 * A line to a server that can go silent, as when a computer loses its power: what is sent on the connections made so far
 * goes nowhere, and nobody closes them. New connections work, as with a successor.
 */
export async function openLine(target: string): Promise<{ url: string; goSilent: () => void }> {
  const url = new URL(target);
  const { hostname, port } = url;
  const sockets = new Set<Socket>();
  const silent = new WeakSet<Socket>();
  const server = createServer((near) => {
    const far = connect(Number(port), hostname);
    for (const [from, to] of [
      [near, far],
      [far, near],
    ] as const) {
      sockets.add(from);
      from.on('data', (data) => {
        if (!silent.has(near)) to.write(data);
      });
      from.on('error', () => undefined);
      from.on('close', () => {
        if (from === near || !silent.has(near)) to.destroy();
      });
    }
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  atEnd(() => {
    server.close();
    for (const socket of sockets) socket.destroy();
  });
  url.host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  return {
    url: url.href,
    goSilent: () => {
      for (const socket of sockets) silent.add(socket);
    },
  };
}

export async function createOrg(): Promise<string> {
  const id = randomUUID();
  await admin.query('INSERT INTO core.organizations (id, slug, name) VALUES ($1, $2, $2)', [
    id,
    `t-${id.slice(0, 13)}`,
  ]);
  return id;
}

export async function count(query: string, values: unknown[]): Promise<number> {
  const { rows } = await admin.query<{ n: string }>(`SELECT count(*) AS n FROM ${query}`, values);
  return Number(rows[0]?.n);
}

export const webUrl = 'https://app.example';
export const secretKey = (id: string): string => `${id}:${randomBytes(32).toString('base64')}`;
export const signingKey = (id: string): string =>
  `${id}:${generateKeyPairSync('ed25519').privateKey.export({ format: 'der', type: 'pkcs8' }).toString('base64')}`;

export const baseEnv = {
  NODE_ENV: 'test',
  DATABASE_URL_CORE: urls.core,
  DATABASE_URL_IDENTITY: urls.identity,
  DATABASE_URL_SYSTEM: urls.system,
  REDIS_CACHE_URL: urls.cache,
  REDIS_QUEUE_URL: urls.queue,
  SMTP_URL: urls.smtp,
  MAIL_FROM: 'SaaS <no-reply@saas.example>',
  NOTIFICATION_EMAIL_DELAY_SECONDS: '1',
  STORAGE_REGION: 'us-east-1',
  STORAGE_URL: urls.storage,
  STORAGE_ACCESS_KEY_ID: 'local-files',
  STORAGE_SECRET_ACCESS_KEY: 'local-files',
  STORAGE_UPLOADS_BUCKET: 'saas-uploads',
  STORAGE_FILES_BUCKET: 'saas-files',
  SCANNER_URL: urls.scanner,
  STRIPE_API_URL: urls.payments,
  AI_URL: urls.ai,
  API_URL: 'http://api.example',
  WEB_URL: webUrl,
  CORS_ORIGINS: webUrl,
  GOOGLE_CLIENT_ID: 'google-client',
  GOOGLE_CLIENT_SECRET: 'google-secret',
  GITHUB_CLIENT_ID: 'github-client',
  GITHUB_CLIENT_SECRET: 'github-secret',
  RATE_LIMIT_PER_MINUTE: '100000',
  USER_RATE_LIMIT_PER_MINUTE: '100000',
  // Each Browser below then has an address of its own.
  TRUSTED_PROXY_HOPS: '1',
  ...inject('keys'),
};

export async function startApi(
  env: Record<string, string> = {},
  extra: Type[] = [],
): Promise<NestFastifyApplication> {
  const config = loadApiConfig({ ...baseEnv, ...env });
  const redis = connectRedis(config.REDIS_CACHE_URL, logger);
  const cache = new Cache(redis, logger);
  const module = ApiModule.register(config, logger, cache);
  const app = await createApiApp(
    { ...module, imports: [...(module.imports ?? []), ...extra] },
    config,
    logger,
    cache,
  );
  await app.init();
  await app.getHttpAdapter().getInstance().ready();
  if (!env['REDIS_CACHE_URL']) await vi.waitUntil(() => redis.status === 'ready');
  atEnd(async () => {
    await app.close();
    redis.disconnect();
  });
  return app;
}

export async function startWorker(env: Record<string, string> = {}): Promise<NestFastifyApplication> {
  const module: DynamicModule = WorkerModule.register(loadWorkerConfig({ ...baseEnv, ...env }), logger);
  const app = await NestFactory.create<NestFastifyApplication>(module, new FastifyAdapter(), {
    logger: false,
  });
  await app.init();
  atEnd(() => app.close());
  return app;
}

/** Listens on a free port. The API must listen too, because this process reads the public keys from it. */
export async function startRealtime(
  env: Record<string, string>,
): Promise<{ app: NestFastifyApplication; url: string }> {
  const config = loadRealtimeConfig({ ...baseEnv, ...env });
  const module = RealtimeModule.register(config, logger);
  const app = await NestFactory.create<NestFastifyApplication>(module, new FastifyAdapter(), {
    logger: false,
  });
  app.useWebSocketAdapter(new LiveAdapter(app, config.CORS_ORIGINS));
  await app.listen(0, '127.0.0.1');
  atEnd(() => app.close());
  return { app, url: await app.getUrl() };
}

interface Answer {
  status: number;
  body: any;
  headers: Record<string, string | string[] | number | undefined>;
}

/** Behaves like one browser on the web app's page: keeps cookies, sends its origin, has its own address. */
export class Browser {
  readonly cookies = new Map<string, { value: string; path: string; raw: string }>();
  token: string | null = null;
  ip = `198.18.${randomInt(256)}.${randomInt(256)}`;
  userAgent = 'Mozilla/5.0 (Windows NT 10.0) AppleWebKit/537.36 Chrome/140.0 Safari/537.36';
  origin: string | null = webUrl;

  constructor(private readonly app: NestFastifyApplication) {}

  async send(
    method: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE',
    url: string,
    body?: object,
    headers: Record<string, string> = {},
  ): Promise<Answer> {
    const cookie = [...this.cookies]
      .filter(([, { path }]) => url.startsWith(path))
      .map(([name, { value }]) => `${name}=${value}`)
      .join('; ');
    const response = await this.app.inject({
      method,
      url,
      ...(body && { payload: body }),
      headers: {
        'x-forwarded-for': this.ip,
        'user-agent': this.userAgent,
        ...(this.origin && { origin: this.origin }),
        ...(cookie && { cookie }),
        ...(this.token && { authorization: `Bearer ${this.token}` }),
        ...headers,
      },
    });
    const set = response.headers['set-cookie'] ?? [];
    for (const raw of Array.isArray(set) ? set : [set]) {
      const pair = raw.split(';')[0] ?? '';
      const [name, value] = [pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1)];
      if (/Max-Age=0/.test(raw)) this.cookies.delete(name);
      else
        this.cookies.set(name, {
          value: decodeURIComponent(value),
          path: /Path=([^;]+)/.exec(raw)?.[1] ?? '/',
          raw,
        });
    }
    const text = response.body;
    const json: unknown = text.startsWith('{') ? JSON.parse(text) : text;
    if (typeof json === 'object' && json && 'accessToken' in json) this.token = json.accessToken as string;
    return { status: response.statusCode, body: json, headers: response.headers };
  }

  get = (url: string) => this.send('GET', url);
  post = (url: string, body: object = {}) => this.send('POST', url, body);
}

interface Mail {
  Subject: string;
  Text: string;
}

/** Waits for an email with this subject, the newest first. */
export async function mailTo(address: string, subject: RegExp): Promise<Mail> {
  return await vi.waitFor(
    async () => {
      const found = (await mails(address)).find((mail) => subject.test(mail.Subject));
      if (!found) throw new Error(`no email to ${address} matching ${String(subject)}`);
      return found;
    },
    { timeout: 8_000, interval: 50 },
  );
}

export async function mails(address: string): Promise<Mail[]> {
  const query = encodeURIComponent(`to:"${address}"`);
  const list = (await (await fetch(`${urls.mailbox}/api/v1/search?query=${query}`)).json()) as {
    messages: { ID: string }[];
  };
  return await Promise.all(
    list.messages.map(
      async ({ ID }) => (await (await fetch(`${urls.mailbox}/api/v1/message/${ID}`)).json()) as Mail,
    ),
  );
}

export const linkToken = (mail: Mail): string => /#token=([\w-]{43})/.exec(mail.Text)?.[1] ?? '';
export const newEmail = (name = 'user'): string => `${name}-${randomUUID().slice(0, 8)}@people.example`;
export const goodPassword = 'correct horse battery staple';

export type BuiltInRole =
  'owner' | 'admin' | 'member' | 'viewer' | 'project_manager' | 'team_lead' | 'developer' | 'project_viewer';
export interface Org {
  id: string;
  roles: Record<BuiltInRole, string>;
}

export async function setLimit(orgId: string, metric: string, max: number | null): Promise<void> {
  await admin.query(
    `INSERT INTO core.limit_overrides (org_id, metric, max_value, reason) VALUES ($1, $2, $3, 'test')
     ON CONFLICT (org_id, metric) DO UPDATE SET max_value = excluded.max_value`,
    [orgId, metric, max],
  );
}

/** An organization with the built-in roles, set up by the same database function as a real one. */
export async function createOrgWithRoles(): Promise<Org> {
  const id = await createOrg();
  await admin.query(
    `SELECT set_config('app.org_id', '${id}', true); SELECT app.provision_organization_roles()`,
  );
  // Tests send more than the Free plan allows in a minute. Those about the limit set their own.
  await setLimit(id, 'api_requests_per_minute', null);
  const { rows } = await admin.query<{ system_key: BuiltInRole; id: string }>(
    'SELECT system_key, id FROM core.roles WHERE org_id = $1',
    [id],
  );
  return { id, roles: Object.fromEntries(rows.map((row) => [row.system_key, row.id])) as Org['roles'] };
}

/** A signed-in person. Skips the sign-in steps, which auth.test.ts covers, but the session is real. */
export async function signedIn(
  app: NestFastifyApplication,
  { email = newEmail(), name = 'M' } = {},
): Promise<{ b: Browser; userId: string; email: string }> {
  const user = await admin.query<{ id: string }>(
    `INSERT INTO identity.users (email, display_name, email_verified_at) VALUES ($1, $2, now()) RETURNING id`,
    [email, name],
  );
  const userId = user.rows[0]?.id ?? '';
  const session = await admin.query<{ id: string }>(
    `INSERT INTO identity.sessions (user_id, expires_at, authenticated_at)
     VALUES ($1, now() + interval '1 day', now()) RETURNING id`,
    [userId],
  );
  const b = new Browser(app);
  b.token = await app.get(AccessTokens, { strict: false }).sign(userId, session.rows[0]?.id ?? '');
  return { b, userId, email };
}

export async function addMember(
  app: NestFastifyApplication,
  org: Org,
  role: BuiltInRole | { id: string },
  name?: string,
): Promise<{ b: Browser; userId: string; email: string }> {
  const person = await signedIn(app, name === undefined ? {} : { name });
  await admin.query('INSERT INTO core.organization_members (org_id, user_id, role_id) VALUES ($1, $2, $3)', [
    org.id,
    person.userId,
    typeof role === 'string' ? org.roles[role] : role.id,
  ]);
  return person;
}

/** Gives someone a role in a project, straight in the database. */
export async function joinProject(
  org: Org,
  projectId: string,
  userId: string,
  role: BuiltInRole,
): Promise<void> {
  await admin.query(
    `INSERT INTO core.project_members (org_id, project_id, user_id, role_id) VALUES ($1, $2, $3, $4)
     ON CONFLICT (org_id, project_id, user_id) DO UPDATE SET role_id = excluded.role_id`,
    [org.id, projectId, userId, org.roles[role]],
  );
}

/** Follows nextCursor to the end, two at a time. */
export async function everyPage<T>(b: Browser, url: string): Promise<T[]> {
  const found: T[] = [];
  let cursor: string | null = '';
  while (cursor !== null) {
    const next = cursor && `&cursor=${cursor}`;
    const { status, body } = await b.get(`${url}${url.includes('?') ? '&' : '?'}limit=2${next}`);
    if (status !== 200) throw new Error(`${url} answered ${status}`);
    found.push(...(body.data as T[]));
    cursor = body.nextCursor as string | null;
  }
  return found;
}

export const ifMatch = (version: number): Record<string, string> => ({ 'if-match': `"${version}"` });
