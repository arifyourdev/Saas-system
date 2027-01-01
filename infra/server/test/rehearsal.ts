/**
 * A release from beginning to end, on a server that exists only for this: a new server, one version after another while
 * people use the product, and what can go wrong on the way. Nothing of it can reach the internet.
 *
 *   pnpm rehearse                takes the images saas-core:local, saas-web:local and saas-ai:local
 *   KEEP=1 pnpm rehearse         leaves everything in place at the end, to look at it
 *   ONLY=back,power pnpm rehearse   with what KEEP left: only the steps that have one of these words in their name
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { publish, push } from '../publish.ts';
import type { Answer, Question, Visit } from './outside.ts';

const here = import.meta.dirname;
const name = 'saas-rehearsal';
const server = `${name}-server`;
const outside = `${name}-outside`;
const authority = `${name}-authority`;
const registry = `${name}-registry`;
const entrance = `${name}-entrance`;
const app = 'app.saas.test';
const files = 'files.saas.test';
const acme = 'acme.saas.test';
const site = `https://${app}`;
// One registry with two doors: this one for the Docker that built the images, `registry:5000` for the rehearsal.
const door = '127.0.0.1:5987/saas';
const images = {
  pebble:
    'ghcr.io/letsencrypt/pebble@sha256:0c81f05db371f436c97fb894bd6d2ab8fc9c8e2ce40f8bef8a8e15941bcd75ef',
  registry: 'registry:3@sha256:b16f50434f3fc0f545c4b340b166b0d80f229c027859729bff1407396d006586',
  cosign: /^cosign=(\S+)$/m.exec(readFileSync(join(here, '../saas'), 'utf8'))?.[1] ?? '',
};

// Every version that appears, as the name of a commit.
const commit = (digit: string): string => digit.repeat(40);
const first = commit('1');
const second = commit('2'); // brings a migration, and another setting for a database
const third = commit('3'); // brings one more migration
const broken = commit('4'); // does not start
const wrong = commit('5'); // starts, but is not what it says
const stuck = commit('6'); // its migration fails
const foreign = commit('7'); // signed by somebody else
const unsigned = commit('8');
const disguised = commit('9'); // the first one under another name
const unfit = commit('0'); // its database does not start
const halfway = commit('a'); // only the first of its migrations works

// --- Tools ---

interface Result {
  code: number;
  output: string;
}

function run(command: string, args: string[], input = ''): Promise<Result> {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args);
    let output = '';
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('data', (chunk: Buffer) => (output += chunk.toString()));
    }
    child.on('error', reject);
    child.on('close', (code) => {
      resolve({ code: code ?? 1, output: output.trim() });
    });
    child.stdin.end(input);
  });
}

async function docker(...args: string[]): Promise<string> {
  const { code, output } = await run('docker', args);
  if (code !== 0) throw new Error(`docker ${args.join(' ')}\n${output}`);
  return output;
}

/** As the administrator of the server, who sits in front of it. */
const operator = (command: string): Promise<Result> =>
  run('docker', ['exec', server, 'bash', '-euo', 'pipefail', '-c', command]);
async function onServer(command: string): Promise<string> {
  const { code, output } = await operator(command);
  if (code !== 0) throw new Error(`${command}\n${output}`);
  return output;
}

/** Everything that left the server, which must not contain a secret. */
let heard = '';
/** As GitHub, with the key for deployments. */
async function ssh(...args: string[]): Promise<Result> {
  const result = await run('docker', [
    'exec',
    outside,
    'ssh',
    '-o',
    'BatchMode=yes',
    `deploy@${app}`,
    ...args,
  ]);
  heard += result.output;
  return result;
}
async function deploy(version: string): Promise<string> {
  const { code, output } = await ssh(`deploy ${version}`);
  assert.equal(code, 0, output);
  return output;
}
async function refused(command: string, why: RegExp): Promise<void> {
  const { code, output } = await ssh(command);
  assert.notEqual(code, 0, output);
  assert.match(output, why);
}
const inService = async (): Promise<string> =>
  /In service: (\w*)/.exec((await ssh('status')).output)?.[1] ?? '';

async function ask(question: Question): Promise<Answer> {
  const input = JSON.stringify(question);
  const { output } = await run(
    'docker',
    ['exec', '-i', outside, 'node', '/rehearsal/outside.ts', 'request'],
    input,
  );
  try {
    return JSON.parse(output) as Answer;
  } catch {
    throw new Error(`${question.url}\n${output}`);
  }
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));
async function until<T>(
  what: string,
  seconds: number,
  look: () => Promise<T | undefined | false>,
): Promise<T> {
  const end = Date.now() + seconds * 1000;
  for (;;) {
    const found = await look();
    if (found) return found;
    if (Date.now() > end) throw new Error(`${what}: not within ${seconds} seconds`);
    await wait(500);
  }
}

// --- Versions ---

const derive = async (tag: string, from: string, ...lines: string[]): Promise<void> => {
  const { code, output } = await run(
    'docker',
    ['build', '--quiet', '--tag', tag, '-'],
    [`FROM ${from}`, ...lines].join('\n'),
  );
  if (code !== 0) throw new Error(output);
};

interface Change {
  core?: string;
  web?: string;
  release?: string;
  /** Which key signs it. */
  key?: 'ours' | 'foreign' | 'none';
}

/** The images that were built, as a version of their own, with a change that the rehearsal needs. */
async function make(
  version: string,
  { core = '', web = '', release, key = 'ours' }: Change = {},
): Promise<void> {
  const label = `ENV APP_VERSION=${version}`;
  await Promise.all([
    derive(`saas-core:${version}`, 'saas-core:local', label, core),
    derive(`saas-web:${version}`, 'saas-web:local', label, web),
    derive(`saas-ai:${version}`, 'saas-ai:local', label),
  ]);
  let address = publish(door, version, 'registry:5000/saas');
  if (release) {
    await derive(`saas-release:${version}`, `saas-release:${version}`, release);
    address = `registry:5000/saas/release@${push(`saas-release:${version}`, `${door}/release:${version}`)}`;
  }
  if (key !== 'none') await sign(address, key);
}
const cosign = (...args: string[]): Promise<string> =>
  docker(
    ...['run', '--rm', '--user', '0', '--network', name, '--volume', `${name}-keys:/keys`],
    ...['--env', 'COSIGN_PASSWORD=', images.cosign, ...args],
  );
const sign = (address: string, key: string): Promise<string> =>
  cosign(
    'sign',
    '--yes',
    '--allow-http-registry',
    '--key',
    `/keys/${key}.key`,
    '--signing-config',
    '/keys/offline.json',
    address,
  );

const migration = (number: number, statement: string): string =>
  `COPY <<EOF /release/migrations/9999010100000${number}_rehearsal.sql\n-- migrate:up\n${statement}\n-- migrate:down\nEOF\n`;
// What the second version changes. Every one after it has that too, as it is with commits that follow each other.
const ofSecond =
  migration(1, 'create table core.rehearsal (id int);') +
  `RUN sed -i 's/ 128mb, --maxmemory-policy/ 129mb, --maxmemory-policy/' /release/compose.yaml\n`;
const ofThird = migration(2, 'create table core.rehearsal_two (id int);');

const change = (setting: string, value: string): Promise<string> =>
  onServer(`sed -i 's|^${setting}=.*|${setting}=${value}|' /etc/saas/settings.env`);

// --- People ---

/** Somebody with an account, an organization, a task and a file. */
const person = {
  email: `ann.${randomUUID().slice(0, 8)}@example.test`,
  password: `four calm rivers ${randomUUID()}`,
};
const content = `A file of Ann ${randomUUID()}`;
let token = '';
let filePath = '';

async function api(method: string, path: string, body?: object): Promise<Record<string, unknown>> {
  const { status, text } = await ask({
    url: `${site}/v1${path}`,
    method,
    headers: {
      origin: site,
      ...(body && { 'content-type': 'application/json' }),
      ...(token && { authorization: `Bearer ${token}` }),
      ...(method === 'POST' && { 'idempotency-key': randomUUID() }),
    },
    ...(body && { body: JSON.stringify(body) }),
  });
  assert.ok(status < 300, `${method} ${path} answered ${status}: ${text}`);
  return text ? (JSON.parse(text) as Record<string, unknown>) : {};
}

const asAnn = (path: string): Question => ({
  url: `${site}/v1${path}`,
  headers: { authorization: `Bearer ${token}` },
});

async function signIn(): Promise<void> {
  token = '';
  token = (await api('POST', '/auth/login', person))['accessToken'] as string;
}

async function readFile(): Promise<string> {
  const { url } = await api('GET', `${filePath}/download`);
  return (await ask({ url: url as string })).text;
}

const oldFile = '/_next/static/chunks/only-in-the-first-version.js';

/** Does something while people use the product, and returns what they noticed. */
async function whileVisited(work: () => Promise<unknown>): Promise<Visit> {
  await signIn();
  const paths = ['/health', '/v1/plans', '/login', oldFile];
  const crowd = spawn('docker', [
    'exec',
    '-i',
    outside,
    'node',
    '/rehearsal/outside.ts',
    'visit',
    site,
    token,
    ...paths,
  ]);
  let output = '';
  crowd.stdout.on('data', (chunk: Buffer) => (output += chunk.toString()));
  crowd.stderr.on('data', (chunk: Buffer) => (output += chunk.toString()));
  const over = new Promise((resolve) => crowd.on('close', resolve));
  try {
    await wait(2_000);
    await work();
    await wait(2_000);
  } finally {
    crowd.stdin.end();
    await over;
  }
  const visit = JSON.parse(output) as Visit;
  assert.deepEqual(visit.failures, []);
  console.log(
    `  ${visit.requests} requests, ${visit.repeated} repeated, slowest ${visit.slowestMs} ms; ` +
      `live updates: ${visit.reconnected} new connections, silent for ${visit.longestSilenceMs} ms at most`,
  );
  return visit;
}

// --- The rehearsal ---

const steps: Record<string, () => Promise<void>> = {
  'the stage: a server, somebody outside, a registry and a certificate authority': async () => {
    await clean();
    await Promise.all(
      ['server', 'outside'].map((part) =>
        docker('build', '--quiet', `--target=${part}`, `--tag=${name}:${part}`, here),
      ),
    );
    await docker('network', 'create', '--internal', '--ipv6', name);
    const start = (container: string, network: string, options: string[], ...image: string[]) =>
      docker('run', '--detach', `--name=${container}`, `--network=${network}`, ...options, ...image);
    const store = `--volume=${name}-registry:/var/lib/registry`;
    const keys = `--volume=${name}-keys:/keys`;
    const certificate = `openssl req -x509 -newkey ed25519 -noenc -days 2 -subj /CN=${acme} -addext subjectAltName=DNS:${acme}`;
    await docker(
      ...['run', '--rm', keys, `${name}:outside`, ...certificate.split(' ')],
      ...['-keyout', '/keys/authority.key', '-out', '/keys/authority.pem'],
    );
    await Promise.all([
      start(registry, name, ['--network-alias=registry', store], images.registry),
      start(entrance, 'host', [store, '--env=REGISTRY_HTTP_ADDR=127.0.0.1:5987'], images.registry),
      start(
        authority,
        name,
        [
          keys,
          `--network-alias=${acme}`,
          '--env=PEBBLE_VA_NOSLEEP=1',
          `--volume=${join(here, 'pebble.json')}:/pebble.json:ro`,
        ],
        images.pebble,
        '-config=/pebble.json',
      ),
      start(
        server,
        name,
        [
          '--privileged',
          '--hostname=server',
          `--network-alias=${app}`,
          `--network-alias=${files}`,
          `--volume=${name}-docker:/var/lib/docker`,
        ],
        `${name}:server`,
      ),
      start(
        outside,
        name,
        [`--volume=${here}:/rehearsal:ro`, '--env=NODE_EXTRA_CA_CERTS=/authority.pem'],
        `${name}:outside`,
      ),
    ]);
    await cosign('generate-key-pair', '--output-key-prefix', '/keys/ours');
    await cosign('generate-key-pair', '--output-key-prefix', '/keys/foreign');
    const offline = ['fulcio', 'oidc', 'rekor', 'tsa'].map((service) => `--no-default-${service}`);
    await cosign('signing-config', 'create', ...offline, '--out', '/keys/offline.json');
  },

  'the images of other people, from this computer or from the internet': async () => {
    const compose = readFileSync(join(here, '../compose.yaml'), 'utf8');
    const needed = new Set(
      [...compose.matchAll(/\S+@sha256:[0-9a-f]{64}/g)].map(String).concat(images.cosign),
    );
    await until('Docker on the server', 30, async () => (await operator('docker info')).code === 0);
    const local: string[] = [];
    for (const image of needed) {
      if ((await run('docker', ['image', 'inspect', image])).code === 0) local.push(image);
    }
    if (local.length > 0) {
      await new Promise<void>((resolve, reject) => {
        const save = spawn('docker', ['save', ...local], { stdio: ['ignore', 'pipe', 'inherit'] });
        const load = spawn('docker', ['exec', '-i', server, 'docker', 'load', '--quiet'], {
          stdio: [save.stdout, 'ignore', 'inherit'],
        });
        load.on('close', (code) => {
          if (code === 0) resolve();
          else reject(new Error('docker load failed'));
        });
      });
    }
    // Loaded images have lost their names. Those that were not here are fetched, the only time with a way out.
    await docker('network', 'connect', 'bridge', server);
    for (const image of needed) {
      const [tag = '', digest = ''] = image.split('@');
      await onServer(`docker tag ${digest} ${tag} 2>/dev/null || docker pull --quiet ${image}`);
    }
    await docker('network', 'disconnect', 'bridge', server);
  },

  'the versions': async () => {
    const only = `COPY <<EOF /app/apps/web/.next/static/chunks/${oldFile.split('/').at(-1)}\n// first\nEOF`;
    await make(first, { web: only });
    await make(second, { release: ofSecond });
  },

  'a new server': async () => {
    await docker('cp', join(here, '..'), `${server}:/root/setup`);
    await docker(
      'exec',
      outside,
      'bash',
      '-c',
      'ssh-keygen -q -t ed25519 -N "" -C github -f ~/.ssh/id_ed25519',
    );
    const key = await docker('exec', outside, 'cat', '/root/.ssh/id_ed25519.pub');
    const setup = `cd /root/setup && bash setup.sh ${app} ${files} Example/Product "${key}"`;
    // What GitHub has to know about the server, or it would talk to anybody who takes its place.
    const known = /^KNOWN_HOSTS=(.+)$/m.exec(await onServer(setup))?.[1];
    await docker('exec', outside, 'bash', '-c', `echo '${known}' >~/.ssh/known_hosts`);
    const settings = await onServer('cat /etc/saas/settings.env');
    assert.equal(await onServer('stat -c "%a %U" /etc/saas/settings.env'), '600 root');
    const secrets = secretsIn(settings);
    assert.equal(secrets.length, 11);
    assert.equal(new Set(secrets).size, 11);
    assert.ok(secrets.every((secret) => secret.length >= 32));
    assert.match(settings, /^RELEASES=ghcr\.io\/example\/product\/release$/m);
    // Again, as for a new setting: what exists stays as it is, and what is missing comes back.
    await onServer(`sed -i '/^APP_AI_PASSWORD=/d' /etc/saas/settings.env && ${setup}`);
    const again = await onServer('cat /etc/saas/settings.env');
    assert.deepEqual(
      again.split('\n').filter((line) => !line.startsWith('APP_AI_PASSWORD=')),
      settings.split('\n').filter((line) => !line.startsWith('APP_AI_PASSWORD=')),
    );
    assert.match(again, /^APP_AI_PASSWORD=\w{48}$/m);

    // What is different in a rehearsal: our own authority, registry and key for signatures.
    await docker('exec', outside, 'bash', '-c', `curl -sk https://${acme}:15000/roots/0 >/authority.pem`);
    const different = {
      ACME_URL: `https://${acme}:14000/dir`,
      ACME_CA: '/etc/nginx/saas/authority.pem',
      RELEASES: 'registry:5000/saas/release',
      SIGNED_BY: '--key=/docker/ours.pub --rekor-threshold=0 --timestamp-threshold=0 --allow-http-registry',
      OPENAI_API_KEY: 'rehearsal',
      READY_WITHIN: '60',
      POSTGRES_SHARED_BUFFERS: '128MB',
    };
    for (const [setting, value] of Object.entries(different)) await change(setting, value);
    for (const [file, target] of [
      ['ours.pub', '/root/.docker'],
      ['authority.pem', '/var/lib/saas/nginx'],
    ]) {
      const text = await docker(
        'run',
        '--rm',
        `--volume=${name}-keys:/keys`,
        `${name}:outside`,
        'cat',
        `/keys/${file}`,
      );
      await onServer(`mkdir -p ${target} && echo '${text}' >${target}/${file}`);
    }
  },

  'the first version': async () => {
    const output = await deploy(first);
    assert.match(output, /In service now: nothing/);
    assert.equal(await inService(), first);
  },

  'the front door': async () => {
    const page = await ask({ url: `${site}/login` });
    assert.equal(page.status, 200);
    assert.match(page.headers['content-security-policy'] ?? '', /'nonce-\w+'/);
    assert.equal(page.headers['content-encoding'], 'gzip');
    for (const { headers } of [page, await ask({ url: `${site}/v1/plans` })]) {
      assert.equal(headers['strict-transport-security'], 'max-age=63072000');
      assert.equal(headers['server'], 'nginx');
    }
    const plain = await ask({ url: `http://${app}/login?next=1` });
    assert.deepEqual([plain.status, plain.headers['location']], [308, `${site}/login?next=1`]);
    const file = await ask({ url: `${site}${oldFile}` });
    assert.deepEqual(
      [file.status, file.headers['cache-control']],
      [200, 'public, max-age=31536000, immutable'],
    );

    // What is meant for our own services only. The web app answers, which does not know these pages.
    for (const path of [
      '/internal/ai/tools',
      '/health/ready',
      '/health/live',
      '/.well-known/jwks.json',
      '/metrics',
    ]) {
      const { status, headers } = await ask({ url: `${site}${path}` });
      assert.deepEqual([path, status, headers['content-type']], [path, 404, 'text/html; charset=utf-8']);
    }
    const large = await ask({ url: `${site}/v1/auth/login`, method: 'POST', body: 'x'.repeat(3_000_000) });
    assert.deepEqual(
      [large.status, (JSON.parse(large.text) as { code: string }).code],
      [413, 'payload_too_large'],
    );
    assert.equal((await ask({ url: `https://${files}/` })).status, 404);
    assert.equal((await ask({ url: `https://${files}/saas-files/` })).status, 403);

    // Another name gets no certificate and no answer, and nothing else listens.
    const target = await docker('inspect', '--format', address, server);
    const curl = (...args: string[]) =>
      run('docker', ['exec', outside, 'curl', '--silent', '--insecure', ...args]);
    assert.equal(
      (await curl('--resolve', `other.saas.test:443:${target}`, 'https://other.saas.test')).code,
      35,
    );
    assert.equal((await curl(`http://${target}`)).code, 52);
    const ports = '22 25 80 443 2375 3000 3001 3002 3100 3310 5432 6379 6432 8000 8025 8333 8888 9333';
    const look = `for port in ${ports}; do timeout 1 bash -c "</dev/tcp/${target}/$port" 2>/dev/null && echo $port; done; true`;
    assert.equal(await docker('exec', outside, 'bash', '-c', look), '22\n80\n443');
  },

  'the way out, which only some have': async () => {
    const networks = `docker network ls --quiet --filter name=^saas- | xargs docker network inspect --format`;
    const names = '{{if not .Internal}}{{range .Containers}}{{println .Name}}{{end}}{{end}}';
    const open = new Set((await onServer(`${networks} '${names}'`)).match(/[\w-]+/g));
    assert.deepEqual(
      [...open].sort(),
      ['base-clamav', 'base-mail', 'base-nginx', 'blue-ai', 'blue-ai-worker', 'blue-api', 'blue-worker']
        .map((part) => `saas-${part}-1`)
        .concat('saas-blue-api-2')
        .sort(),
    );
    const somebody = await docker('inspect', '--format', address, authority);
    const look = `require('net').connect(15000, '${somebody}', () => process.exit(0)).on('error', () => process.exit(1))`;
    const reaches = (part: string) =>
      operator(`timeout 3 docker exec saas-blue-${part}-1 /nodejs/bin/node -e "${look}"`);
    assert.equal((await reaches('api')).code, 0);
    assert.notEqual((await reaches('web')).code, 0);
    assert.notEqual((await reaches('realtime')).code, 0);
  },

  'the key of GitHub, which opens nothing else': async () => {
    const possible = /Possible: deploy VERSION/;
    for (const command of [
      '',
      'id',
      'status; id',
      `deploy ${first}; id`,
      'deploy $(id)',
      'remote status',
      'deploy 1234',
    ]) {
      await refused(command, possible);
    }
    await refused('rollback', /no version before/);
    await refused(`deploy ${'f'.repeat(40)}`, /There is no release/);
    const tunnel = ['-o', 'BatchMode=yes', '-W', '127.0.0.1:8025', `deploy@${app}`];
    const { code, output } = await run('docker', ['exec', outside, 'ssh', ...tunnel]);
    assert.notEqual(code, 0);
    assert.match(output, /prohibited/);
  },

  'somebody signs up, from both kinds of addresses, and keeps a file': async () => {
    await api('POST', '/auth/register', { email: person.email });
    const link = await until('The email', 20, async () => {
      const mailbox = 'http://127.0.0.1:8025/api/v1';
      const { messages } = JSON.parse(await onServer(`curl -s ${mailbox}/messages`)) as {
        messages: { ID: string }[];
      };
      const id = messages[0]?.ID;
      return id && /#token=([\w-]+)/.exec(await onServer(`curl -s ${mailbox}/message/${id}`))?.[1];
    });
    await api('POST', '/auth/register/complete', {
      token: link,
      displayName: 'Ann',
      password: person.password,
    });
    await signIn();
    for (const family of [4, 6] as const) {
      const { status } = await ask({
        url: `${site}/v1/auth/login`,
        family,
        method: 'POST',
        headers: { origin: site, 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.9' },
        body: JSON.stringify(person),
      });
      assert.equal(status, 200);
    }
    const networks = `{{with index .NetworkSettings.Networks "${name}"}}{{.IPAddress}} {{.GlobalIPv6Address}}{{end}}`;
    const mine = (await docker('inspect', '--format', networks, outside)).split(' ').sort();
    const sessions = (await api('GET', '/me/sessions'))['data'] as { ip: string }[];
    assert.deepEqual([...new Set(sessions.map(({ ip }) => ip))].sort(), mine);

    const org = `/orgs/${(await api('POST', '/orgs', { name: 'Harbour Works' }))['id'] as string}`;
    const project = (await api('POST', `${org}/projects`, { name: 'Website' }))['id'] as string;
    const task = (await api('POST', `${org}/projects/${project}/tasks`, { title: 'Rehearse' }))[
      'id'
    ] as string;
    const announced = (await api('POST', `${org}/tasks/${task}/attachments`, {
      fileName: 'ann.txt',
      sizeBytes: content.length,
      contentType: 'text/plain',
    })) as { attachment: { id: string }; upload: { url: string; fields: Record<string, string> } };
    const { url, fields } = announced.upload;
    assert.ok(url.startsWith(`https://${files}/`), url);
    const sent = await ask({
      url,
      method: 'POST',
      headers: { origin: site },
      form: { fields, file: content },
    });
    assert.deepEqual([sent.status, sent.headers['access-control-allow-origin']], [204, site]);
    filePath = `${org}/tasks/${task}/attachments/${announced.attachment.id}`;
    await api('POST', `${filePath}/complete`);
    await until('The scan', 60, async () => (await ask(asAnn(`${filePath}/download`))).status === 200);
    assert.equal(await readFile(), content);
  },

  'the second version, while people use the first': async () => {
    const { versions } = await whileVisited(() => deploy(second));
    assert.deepEqual(versions, ['1', '2']);
    assert.equal(await onServer(tables), 'core.rehearsal');
    assert.match(await onServer(cache), /129mb/);
    assert.equal(await readFile(), content);
    const running = await onServer(`docker ps --format '{{.Names}}' | grep -c '^saas-blue-' || true`);
    assert.equal(running, '0');
  },

  'versions that are not ours': async () => {
    await make(unsigned, { key: 'none' });
    await refused(`deploy ${unsigned}`, /is not signed by our workflow/);
    await make(foreign, { key: 'foreign' });
    await refused(`deploy ${foreign}`, /is not signed by our workflow/);
    // Signed by us, but under the name of another version.
    push(`saas-release:${first}`, `${door}/release:${disguised}`);
    await refused(`deploy ${disguised}`, /This is not release 9+, but 1+/);
    assert.equal(await inService(), second);
  },

  'faulty versions, while people use the second': async () => {
    const half = migration(2, 'create table core.half (id int); select 1 / 0;');
    await make(stuck, { release: ofSecond + half });
    await make(broken, {
      release: ofSecond,
      core: 'ENTRYPOINT ["/nodejs/bin/node", "-e", "process.exit(1)"]',
    });
    await make(wrong, { release: ofSecond, web: 'ENV APP_VERSION=0' });
    await make(unfit, { release: `${ofSecond}RUN sed -i 's/allkeys-lru/nonsense/' /release/compose.yaml` });
    await change('READY_WITHIN', '20');
    const { versions } = await whileVisited(async () => {
      await refused(`deploy ${stuck}`, /A migration failed/);
      await refused(`deploy ${broken}`, /does not get ready/);
      await refused(`deploy ${wrong}`, /does not answer as it should/);
      await refused(`deploy ${unfit}`, /does not start\. Still in service: 2+\. To see why: .* saas-base /);
    });
    await change('READY_WITHIN', '60');
    assert.deepEqual(versions, ['2', '0', '2']);
    assert.equal(await inService(), second);
    assert.equal(await onServer(tables), 'core.rehearsal');
  },

  'the way back, while people use the second': async () => {
    const { versions } = await whileVisited(async () => {
      const { code, output } = await ssh('rollback');
      assert.equal(code, 0, output);
    });
    assert.deepEqual(versions, ['2', '1']);
    await refused('rollback', /no version before/);
    await refused(`rollback ${second}`, /has not been in service here/);
    // Databases keep the version that they have.
    assert.match(await onServer(cache), /129mb/);
    assert.equal(await readFile(), content);
  },

  'a changed setting': async () => {
    await deploy(second);
    await change('APP_NAME', 'Harbour Board');
    // By hand, in a shell that has a variable with the name of a setting.
    const { versions } = await whileVisited(() => onServer('APP_NAME=Wrong saas deploy'));
    assert.deepEqual(versions, ['2']);
    assert.match((await ask({ url: `${site}/login` })).text, /<title>[^<]*Harbour Board/);
    // Of all that came by until now, the last five stay.
    assert.equal(await onServer('ls /var/lib/saas/releases | wc -l'), '5');
    // One that is missing stops everything before it begins.
    await onServer(`sed -i 's/^AI_SERVICE_SECRETS=/#&/' /etc/saas/settings.env`);
    await refused(`deploy ${second}`, /AI_SERVICE_SECRETS/);
    await onServer(`sed -i 's/^#AI_SERVICE_SECRETS=/AI_SERVICE_SECRETS=/' /etc/saas/settings.env`);
    // One that a database cannot start with is taken back.
    await change('POSTGRES_SHARED_BUFFERS', 'nonsense');
    await refused(`deploy ${second}`, /does not start\. Still in service: 2+/);
    await signIn();
    assert.equal(await readFile(), content);
    await change('POSTGRES_SHARED_BUFFERS', '128MB');
  },

  'two migrations, and only the first one works': async () => {
    const release = ofSecond + ofThird + migration(3, 'select 1 / 0;');
    await make(halfway, { release });
    await refused(`deploy ${halfway}`, /A migration failed/);
    // The first version has never met that one.
    await refused(`rollback ${first}`, /The database has changed since version 1+/);
  },

  'a lost connection, and two deployments at once': async () => {
    await make(third, { release: ofSecond + ofThird });
    const options = ['-o', 'BatchMode=yes', `deploy@${app}`, `deploy ${third}`];
    await run('docker', ['exec', outside, 'timeout', '4', 'ssh', ...options]);
    await refused(`deploy ${second}`, /Another deployment is running/);
    await until('The deployment without its connection', 90, async () => (await inService()) === third);
    await until(
      'The end of it',
      60,
      async () => !/saas-\w+-api-1 +Up[\s\S]*saas-\w+-api-1 +Up/.test((await ssh('status')).output),
    );
    assert.equal(await inService(), third);
  },

  'the power fails': async () => {
    await docker('kill', server);
    await docker('start', server);
    await until('The product after a power failure', 120, async () => {
      const { status, text } = await ask({ url: `${site}/health` }).catch(() => ({ status: 0, text: '' }));
      return status === 200 && text.includes(third);
    });
    await until(
      'The API after a power failure',
      60,
      async () => (await ask({ url: `${site}/v1/plans` })).status === 200,
    );
    await signIn();
    assert.equal(await readFile(), content);
    assert.equal((await onServer(`docker ps --format '{{.Names}}'`)).match(/saas-\w+-web-1/g)?.length, 1);
  },

  'the application is away': async () => {
    await onServer(
      `docker ps --quiet --filter name='saas-(blue|green)-(api|web)' | xargs docker stop --timeout 1`,
    );
    const call = await ask({ url: `${site}/v1/plans` });
    assert.deepEqual([call.status, call.headers['content-type']], [503, 'application/problem+json']);
    assert.equal((JSON.parse(call.text) as { code: string }).code, 'unavailable');
    const page = await ask({ url: `${site}/login` });
    assert.deepEqual([page.status, page.headers['cache-control']], [503, 'no-store']);
    assert.match(page.text, /Back in a moment/);
    for (const { headers } of [call, page]) assert.ok(Number(headers['retry-after']) > 0);
  },

  'what leaves the server': async () => {
    const settings = await onServer('cat /etc/saas/settings.env');
    for (const secret of secretsIn(settings)) assert.ok(!heard.includes(secret));
  },
};

const address = `{{(index .NetworkSettings.Networks "${name}").IPAddress}}`;
const cache = `docker inspect --format '{{.Config.Cmd}}' saas-base-redis-cache-1`;
const tables = `docker exec saas-base-postgres-1 psql -U postgres -d saas -Atc "select schemaname || '.' || tablename from pg_tables where tablename in ('rehearsal', 'half')"`;

function secretsIn(settings: string): string[] {
  return settings
    .slice(settings.indexOf('--- Secrets'))
    .split('\n')
    .filter((line) => /^[A-Z_]+=./.test(line))
    .map((line) => line.slice(line.indexOf('=') + 1).replace(/^\w+:/, ''));
}

async function clean(): Promise<void> {
  await run('docker', ['rm', '--force', '--volumes', server, outside, authority, registry, entrance]);
  await run('docker', ['network', 'rm', name]);
  await run('docker', ['volume', 'rm', ...['docker', 'keys', 'registry'].map((part) => `${name}-${part}`)]);
  const made = [
    ...[first, second, third, broken, wrong, stuck],
    ...[foreign, unsigned, disguised, unfit, halfway],
  ];
  const tags = made.flatMap((version) =>
    ['core', 'web', 'ai', 'release'].flatMap((part) => [
      `saas-${part}:${version}`,
      `${door}/${part}:${version}`,
    ]),
  );
  await run('docker', ['image', 'rm', ...tags]);
}

const only = process.env['ONLY']?.split(',');
const began = Date.now();
const time = (since: number): string => `${Math.round((Date.now() - since) / 1000)} s`;
try {
  for (const [title, work] of Object.entries(steps)) {
    if (only && !only.some((word) => title.includes(word))) continue;
    const start = Date.now();
    console.log(title);
    await work();
    console.log(`  fine, ${time(start)}`);
  }
  console.log(`\nEverything went as it should, in ${time(began)}.`);
} catch (error) {
  console.error(error);
  process.exitCode = 1;
} finally {
  if (!process.env['KEEP'] && !only) await clean();
}
