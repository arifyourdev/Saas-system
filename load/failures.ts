import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

import { addressOf, base, data, instances, route, sql, type Person } from './environment.ts';

const run = promisify(execFile);
const docker = async (...args: string[]) => (await run('docker', args)).stdout.trim();
const container = (service: string, number = 1) => `saas-load-${service}-${number}`;

/** What breaks, while people work. Each ends with everything running again. */
export const failures: Record<string, { what: string; cause: () => Promise<void> }> = {
  'api-crash': {
    what: 'One of four API servers dies and is replaced 10 seconds later',
    cause: () => crash(['api'], 2, 10),
  },
  deploy: { what: 'All API servers are replaced, one after another, as in a release', cause: replaceAll },
  'cache-outage': {
    what: 'Redis for cache, limits and live updates is gone for 15 seconds',
    cause: () => crash(['redis-cache'], 1, 15),
  },
  'queue-outage': {
    what: 'Redis for jobs is gone for 15 seconds',
    cause: () => crash(['redis-queue'], 1, 15),
  },
  'worker-crash': {
    what: 'All workers die and are replaced 10 seconds later',
    cause: () => crash(['worker'], 0, 10),
  },
  'pooler-crash': {
    what: 'PgBouncer dies and is replaced 2 seconds later',
    cause: () => crash(['pgbouncer'], 1, 2),
  },
  'database-crash': {
    what: 'PostgreSQL is killed without warning and starts again 3 seconds later',
    cause: () => crash(['postgres'], 1, 3),
  },
  'cache-vanishes': {
    what: 'The computer of the cache disappears without a word, and another takes over 3 seconds later',
    cause: () => vanish('redis-cache', 3),
  },
  'queue-vanishes': {
    what: 'The computer of the job queue disappears without a word, and another takes over 3 seconds later',
    cause: () => vanish('redis-queue', 3),
  },
  'pooler-vanishes': {
    what: 'The computer of PgBouncer disappears without a word, and another takes over 3 seconds later',
    cause: () => vanish('pgbouncer', 3),
  },
  'database-vanishes': {
    what: 'The computer of PostgreSQL disappears without a word, and another takes over 3 seconds later',
    cause: () => vanish('postgres', 3),
  },
  'blocked-table': {
    what: 'Something locks the table of tasks for 10 seconds',
    cause: async () => {
      await sql('begin; lock table core.tasks in access exclusive mode; select pg_sleep(10); commit');
    },
  },
};

/** Kills containers as a power cut would. Number 0 means all of that service. */
async function crash(services: string[], number: number, seconds: number): Promise<void> {
  const names = services.flatMap((service) =>
    number > 0
      ? [container(service, number)]
      : Array.from({ length: instances.worker }, (_, i) => container(service, i + 1)),
  );
  await docker('kill', '--signal', 'KILL', ...names);
  await sleep(seconds * 1000);
  await docker('start', ...names);
}

/**
 * A program that crashes still has an operating system, which closes its connections. A computer without power, or one
 * that the network has lost, closes nothing: whoever asked it something waits. Its successor has another address.
 */
async function vanish(service: string, seconds: number): Promise<void> {
  const name = container(service);
  const network = 'saas-load_default';
  await docker('network', 'disconnect', network, name);
  await docker('kill', '--signal', 'KILL', name);
  await sleep(seconds * 1000);
  // Keeps the old address for a minute without ever answering. A successor there would refuse the old connections.
  const image = await docker('inspect', '-f', '{{.Config.Image}}', container('load-balancer'));
  const silent = ['--network', network, '--user', 'root', '--cap-add', 'NET_ADMIN', '--entrypoint', 'sh'];
  await docker('run', '-d', '--rm', ...silent, image, '-c', 'ip route flush dev eth0; sleep 60');
  // In this order, or it would start without a way to look up the names of the others.
  await docker('network', 'connect', '--alias', service, network, name);
  await docker('start', name);
}

/** Like ECS: the load balancer stops sending requests to a server first, and only then it is told to stop. */
async function replaceAll(): Promise<void> {
  const all = Array.from({ length: instances.api }, (_, i) => container('api', i + 1));
  for (const name of all) {
    await route(all.filter((other) => other !== name));
    await sleep(1_000);
    await docker('stop', '-t', '30', name);
    await docker('start', name);
    await untilReady(name);
  }
  await route(null);
}

async function untilReady(name: string): Promise<void> {
  for (let attempt = 0; attempt < 100; attempt++) {
    const answer = await docker(
      'exec',
      container('load-balancer'),
      'wget',
      '-qO-',
      '-T',
      '2',
      `http://${name}:3000/health/ready`,
    ).catch(() => '');
    if (answer.includes('"ok"')) return;
    await sleep(300);
  }
  throw new Error(`${name} did not become ready`);
}

interface Result {
  at: number;
  write: string | null;
  /** Of the first attempt, what someone notices who does not try again. 0: no answer. */
  first: number;
  firstMs: number;
  /** Of the last attempt. */
  last: number;
  totalMs: number;
}

const perSecond = 60;
const before = 8;
const after = 25;

/** Breaks one thing while people work, then checks that nothing confirmed was lost and nothing happened twice. */
export async function fail(name: string): Promise<boolean> {
  const failure = failures[name];
  if (!failure) throw new Error(`Unknown failure. Choose from: ${Object.keys(failures).join(', ')}`);
  const { people } = JSON.parse(readFileSync(join(data, 'people.json'), 'utf8')) as { people: Person[] };
  const teams = new Map<string, Person[]>();
  for (const person of people) {
    if (person.plan === 'pro') teams.set(person.orgId, [...(teams.get(person.orgId) ?? []), person]);
  }
  const list = [...teams.values()];
  const pick = <T>(from: T[]): T => from[Math.floor(Math.random() * from.length)] as T;

  const mark = `failure ${randomUUID()}`;
  const start = Date.now();
  const running: Promise<Result>[] = [];
  const working = { on: true };
  const work = (async () => {
    for (let n = 0; working.on; n++) {
      const team = pick(list);
      const [person, colleague] = [team[n % team.length], team[(n + 1) % team.length]] as [Person, Person];
      const title = n % 3 === 0 ? `${mark} ${n}` : null;
      running.push(request(start, person, colleague, title));
      await sleep(Math.max(0, start + ((n + 1) * 1000) / perSecond - Date.now()));
    }
  })();

  await sleep(before * 1000);
  const broke = Date.now() - start;
  await failure.cause();
  const repaired = Date.now() - start;
  await sleep(after * 1000);
  working.on = false;
  await work;
  const results = await Promise.all(running);

  const bad = results.filter(({ first }) => first === 0 || first >= 500);
  const codes = new Map<number, number>();
  for (const { first } of bad) codes.set(first, (codes.get(first) ?? 0) + 1);
  const lastBad = Math.max(0, ...bad.map(({ at }) => at));
  const during = results.filter(({ at }) => at >= broke && at <= Math.max(repaired, lastBad));
  const slowest = (kept: Result[], key: 'firstMs' | 'totalMs') =>
    kept.map((result) => result[key]).sort((a, b) => a - b)[Math.floor(kept.length * 0.95)] ?? 0;

  const confirmed = results
    .filter(({ write, last }) => write && last === 201)
    .map(({ write }) => write as string);
  const given = results.filter(({ write, last }) => write && last !== 201).length;
  const checked = await check(mark, confirmed);
  const lines = [
    `### ${name}: ${failure.what}`,
    '',
    `${results.length} requests. Broken from ${(broke / 1000).toFixed(0)} s to ${(repaired / 1000).toFixed(0)} s.`,
    `- Failed at the first attempt: ${bad.length}${bad.length ? ` (${[...codes].map(([code, count]) => `${count} × ${code || 'no answer'}`).join(', ')}), the last ${((lastBad - repaired) / 1000).toFixed(1)} s after the repair` : ''}`,
    `- 95% answered within ${slowest(
      results.filter(({ at }) => at < broke),
      'firstMs',
    )} ms before and ${slowest(during, 'firstMs')} ms during the failure`,
    `- Repeated with the same key for 45 s: ${results.filter(({ last }) => last === 0 || last >= 400).length} failed for good, the longest took ${(Math.max(...results.map(({ totalMs }) => totalMs)) / 1000).toFixed(1)} s`,
    `- ${confirmed.length} changes confirmed, ${given} not confirmed. Lost: ${checked.lost}. Made twice: ${checked.twice}`,
    `- Notifications missing after ${checked.waited} s: ${checked.silent}, sent twice: ${checked.loud}`,
    '',
  ];
  const text = lines.join('\n');
  console.log(text);
  writeFileSync(join(data, `failure-${name}.md`), text);
  return checked.lost + checked.twice + checked.silent + checked.loud === 0;
}

/** Repeats what failed, with the same key. The web app does so twice by itself, and again when someone presses the button. */
async function request(
  start: number,
  person: Person,
  colleague: Person,
  title: string | null,
): Promise<Result> {
  const began = Date.now();
  const org = `${base}/v1/orgs/${person.orgId}`;
  const headers = {
    authorization: `Bearer ${person.token}`,
    'x-forwarded-for': addressOf(person),
  };
  const body = { title, assigneeUserId: colleague.userId };
  const make = title
    ? {
        method: 'POST',
        body: JSON.stringify(body),
        headers: { ...headers, 'content-type': 'application/json', 'idempotency-key': randomUUID() },
      }
    : { headers };
  const url = `${org}/projects/${person.projectId}/${title ? 'tasks' : 'board'}`;
  const attempt = async () => {
    try {
      const response = await fetch(url, { ...make, signal: AbortSignal.timeout(15_000) });
      await response.arrayBuffer();
      return response.status;
    } catch {
      return 0;
    }
  };
  const first = await attempt();
  const firstMs = Date.now() - began;
  let last = first;
  for (
    let wait = 500;
    (last === 0 || last >= 500 || last === 409) && Date.now() - began < 45_000;
    wait = Math.min(wait * 2, 4_000)
  ) {
    await sleep(wait * (0.5 + Math.random()));
    last = await attempt();
  }
  return { at: began - start, write: title, first, firstMs, last, totalMs: Date.now() - began };
}

/** Compares what was confirmed with what is there, and waits for the work that follows in the background. */
async function check(mark: string, confirmed: string[]) {
  const rows = async () =>
    JSON.parse(
      await sql(`select coalesce(json_agg(json_build_array(title, tasks, sent)), '[]') from (
        select t.title, count(distinct t.id) as tasks, count(n.id) as sent from core.tasks t
        left join core.notifications n on n.org_id = t.org_id and n.task_id = t.id and n.type = 'task.assigned'
        where t.title like '${mark}%' group by t.title) x`),
    ) as [title: string, tasks: number, sent: number][];
  const began = Date.now();
  let found = await rows();
  while (found.some(([, , sent]) => sent === 0) && Date.now() - began < 60_000) {
    await sleep(2_000);
    found = await rows();
  }
  const titles = new Set(found.map(([title]) => title));
  return {
    lost: confirmed.filter((title) => !titles.has(title)).length,
    twice: found.filter(([, tasks]) => tasks > 1).length,
    silent: found.filter(([, , sent]) => sent === 0).length,
    loud: found.filter(([, tasks, sent]) => sent > tasks).length,
    waited: Math.round((Date.now() - began) / 1000),
  };
}
