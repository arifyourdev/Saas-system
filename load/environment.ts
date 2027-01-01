import { execFile, spawn } from 'node:child_process';
import { createPrivateKey, generateKeyPairSync, randomBytes, sign } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { join } from 'node:path';
import { promisify } from 'node:util';

const root = join(import.meta.dirname, '..');
export const data = join(import.meta.dirname, '.data');
const run = promisify(execFile);
/** The load balancer. */
export const base = 'http://127.0.0.1:3020';
export const instances = { api: 4, worker: 2, realtime: 2 };
/** Known to everyone who reads this. It opens accounts that exist only in the load environment. */
const password = 'load-test-password';

/** Who works during the tests. See signIn(). */
export interface Person {
  userId: string;
  orgId: string;
  plan: string;
  projectId: string;
  token: string;
}
/** Each has an address of their own, as behind a CDN. Otherwise the limit for one address would stop the test. */
export const addressOf = ({ userId }: Person): string =>
  `10.${[24, 26, 28].map((at) => parseInt(userId.slice(at, at + 2), 16)).join('.')}`;

/** Sizes of the data. `small` is for trying out a change of the tests themselves. */
const sizes = {
  full: { big_tasks: 1_000_000, small_orgs: 10_000, small_tasks: 40, medium_orgs: 2_000, small_people: 5 },
  small: { big_tasks: 20_000, small_orgs: 2_600, small_tasks: 10, medium_orgs: 2_000, small_people: 5 },
};
export type Size = keyof typeof sizes;

/** Made on this computer for this environment, and kept because the data below was signed with them. */
function keys(): Record<string, string> {
  const file = join(data, 'keys.json');
  if (!existsSync(file)) {
    mkdirSync(data, { recursive: true });
    const signingKey = generateKeyPairSync('ed25519').privateKey.export({ format: 'der', type: 'pkcs8' });
    const made = {
      APP_SECRET_KEYS: `load1:${randomBytes(32).toString('base64')}`,
      AUTH_SIGNING_KEYS: `load1:${signingKey.toString('base64')}`,
    };
    writeFileSync(file, JSON.stringify(made), { mode: 0o600 });
  }
  return JSON.parse(readFileSync(file, 'utf8')) as Record<string, string>;
}

const files = ['compose.yaml', 'compose.load.yaml'].flatMap((file) => ['-f', `infra/compose/${file}`]);
const options = () => ({ cwd: root, env: { ...process.env, ...keys() }, maxBuffer: 256 * 1024 * 1024 });

/** Runs `docker compose` for the load environment and returns what it printed. */
export async function compose(...args: string[]): Promise<string> {
  const { stdout } = await run('docker', ['compose', ...files, '--profile', 'app', ...args], options());
  return stdout;
}

/** The same with its output on the screen. Returns the exit code. */
export function composeLoud(...args: string[]): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', ['compose', ...files, '--profile', 'app', '--profile', 'load', ...args], {
      ...options(),
      stdio: 'inherit',
    });
    child.once('error', reject);
    child.once('exit', (code) => {
      resolve(code ?? 1);
    });
  });
}

/** As the administrator, past row-level security. */
export async function sql(statement: string): Promise<string> {
  const psql = ['psql', '-U', 'postgres', '-d', 'saas', '-X', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1'];
  return (await compose('exec', '-T', 'postgres', ...psql, '-c', statement)).trim();
}

export async function up(size: Size): Promise<void> {
  await must('build', 'api');
  await must('up', '-d', '--wait', 'postgres', 'pgbouncer', 'redis-queue', 'redis-cache', 'mail', 'storage');
  await must('run', '--rm', 'migrate');
  await must('run', '--rm', 'storage-setup');
  await sql('create extension if not exists pg_stat_statements');
  if ((await sql(`select count(*) from core.organizations`)) === '0') await fill(size);
  await route(null);
  await must('up', '-d', '--wait', 'api', 'worker', 'realtime', 'load-balancer');
  await signIn();
}

/** Tells the load balancer which API servers to use. null: whichever Docker knows. */
export async function route(names: string[] | null): Promise<void> {
  const lines = (names ?? ['api']).map((name) => `server ${name}:3000 resolve max_fails=1 fail_timeout=2s;`);
  mkdirSync(join(data, 'balancer'), { recursive: true });
  writeFileSync(join(data, 'balancer/api.conf'), `${lines.join('\n')}\n`);
  if (await compose('ps', '-q', '--status', 'running', 'load-balancer')) {
    await compose('exec', '-T', 'load-balancer', 'nginx', '-s', 'reload');
  }
}

async function fill(size: Size): Promise<void> {
  const { hash } = createRequire(join(root, 'apps/core/package.json'))('@node-rs/argon2') as {
    hash: (value: string, options: object) => Promise<string>;
  };
  const variables = {
    ...sizes[size],
    // As in apps/core/src/modules/identity/infrastructure/passwords.ts, so that signing in costs the same.
    password_hash: await hash(password, { memoryCost: 19_456, timeCost: 2, parallelism: 1 }),
  };
  const set = Object.entries(variables).flatMap(([name, value]) => ['-v', `${name}=${value}`]);
  for (const file of ['volume', 'load']) {
    await must(
      'exec',
      '-T',
      'postgres',
      'psql',
      '-U',
      'postgres',
      '-d',
      'saas',
      '-X',
      '-q',
      ...set,
      '-f',
      `/db/seed/${file}.sql`,
    );
  }
}

/** Writes who works during the tests, with an access token each, for k6 to read. */
export async function signIn(): Promise<void> {
  const rows = JSON.parse(
    await sql(`
      select json_agg(person) from (
        select s.id as session, s.user_id as "userId", u.email, m.org_id as "orgId", x.plan_key as plan, p.project_id as "projectId",
          (select json_agg(w.id order by w.position) from core.workflow_statuses w
            where w.org_id = m.org_id and w.project_id = p.project_id) as statuses,
          (select json_agg(t.id) from (select id from core.tasks where org_id = m.org_id and project_id = p.project_id
            and completed_at is null and deleted_at is null order by number desc limit 12) t) as tasks
        from identity.sessions s
        join identity.users u on u.id = s.user_id
        join core.organization_members m on m.user_id = s.user_id
        join core.subscriptions x on x.org_id = m.org_id
        cross join lateral (select project_id from core.project_members where org_id = m.org_id and user_id = s.user_id
          order by project_id limit 1) p
        where u.email like '%@volume-%.test' and s.device_id is null) person where tasks is not null`),
  ) as { session: string; userId: string }[];
  const key = createPrivateKey({
    key: Buffer.from(keys()['AUTH_SIGNING_KEYS']?.split(':')[1] ?? '', 'base64'),
    format: 'der',
    type: 'pkcs8',
  });
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const now = Math.floor(Date.now() / 1000);
  const people = rows.map(({ session, ...person }) => {
    const claims = {
      sid: session,
      sub: person.userId,
      iss: 'http://load-balancer',
      aud: 'saas-api',
      iat: now,
    };
    // Longer than in the product, so that a long run does not have to renew thousands of them.
    const body = `${encode({ alg: 'EdDSA', kid: 'load1', typ: 'at+jwt' })}.${encode({ ...claims, exp: now + 12 * 3600 })}`;
    return { ...person, token: `${body}.${sign(null, Buffer.from(body), key).toString('base64url')}` };
  });
  writeFileSync(join(data, 'people.json'), JSON.stringify({ password, people }));
  console.log(`${people.length} people are signed in`);
}

export async function down(): Promise<void> {
  await must('--profile', 'load', 'down', '-v', '--remove-orphans');
}

async function must(...args: string[]): Promise<void> {
  const code = await composeLoud(...args);
  if (code !== 0) throw new Error(`docker compose ${args.slice(0, 3).join(' ')} ended with code ${code}`);
}
