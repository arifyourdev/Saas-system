import { randomUUID } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import { io, type Socket } from 'socket.io-client';

import type { ClientEvents, ServerEvents } from '../packages/contracts/src/realtime.ts';
import { addressOf, base, data, type Person } from './environment.ts';
type Page = Socket<ServerEvents, ClientEvents>;

const changesPerSecond = 10;
/** The target of docs/architecture/01-requirements.md for the slowest 5%. */
const goal = 1000;

/**
 * Opens as many pages as people have at the busiest hour, then measures how long a change takes to reach everyone who has
 * the project open. Run `pnpm load work` at the same time to see it while the servers are busy.
 */
export async function live(pages: number, seconds: number): Promise<boolean> {
  const { people } = JSON.parse(readFileSync(join(data, 'people.json'), 'utf8')) as { people: Person[] };
  const readers = Array.from({ length: pages }, (_, i) => people[i % people.length] as Person);
  const audience = new Map<string, number>();
  for (const { projectId } of readers) audience.set(projectId, (audience.get(projectId) ?? 0) + 1);

  const changes = new Map<string, { sent: number; answered: number; expected: number; heard: number[] }>();
  /** A page can hear of a change before the one who made it has an answer with its ID. */
  const early = new Map<string, number[]>();
  const lost = { connections: 0 };
  const began = Date.now();
  const sockets: Page[] = [];
  for (let i = 0; i < readers.length; i += 100) {
    sockets.push(...(await Promise.all(readers.slice(i, i + 100).map(open))));
  }
  const opened = (Date.now() - began) / 1000;
  for (const socket of sockets) {
    socket.on('disconnect', () => lost.connections++);
    socket.on('hints', (hints) => {
      const now = Date.now();
      for (const { type, id } of hints) {
        if (type !== 'task.created' || !id) continue;
        const heard = changes.get(id)?.heard ?? early.get(id) ?? [];
        heard.push(now);
        if (!changes.has(id)) early.set(id, heard);
      }
    });
  }

  const running: Promise<void>[] = [];
  const refused = { changes: 0 };
  const start = Date.now();
  for (let n = 0; n < seconds * changesPerSecond; n++) {
    const person = readers[Math.floor(Math.random() * readers.length)] as Person;
    running.push(
      (async () => {
        const sent = Date.now();
        const id = await create(person);
        if (!id) refused.changes++;
        else {
          const expected = audience.get(person.projectId) ?? 0;
          changes.set(id, { sent, answered: Date.now(), expected, heard: early.get(id) ?? [] });
        }
      })(),
    );
    await sleep(Math.max(0, start + ((n + 1) * 1000) / changesPerSecond - Date.now()));
  }
  await Promise.all(running);
  await sleep(5_000);
  for (const socket of sockets) {
    socket.removeAllListeners('disconnect');
    socket.disconnect();
  }

  const all = [...changes.values()];
  const from = (key: 'sent' | 'answered') =>
    all.flatMap((change) => change.heard.map((at) => Math.max(0, at - change[key]))).sort((a, b) => a - b);
  const at = (list: number[], share: number) => list[Math.floor(list.length * share)] ?? 0;
  const [sent, answered] = [from('sent'), from('answered')];
  const expected = all.reduce((sum, change) => sum + change.expected, 0);
  const text = [
    `${sockets.length} pages opened in ${opened.toFixed(0)} s, ${lost.connections} connections lost`,
    `${all.length} changes (${refused.changes} refused), heard ${sent.length} times of ${expected}`,
    '',
    '| Until other people know | Median ms | p95 | p99 | Slowest |',
    '|---|---|---|---|---|',
    ...(
      [
        ['from sending the change', sent],
        ['from the answer of the API', answered],
      ] as const
    ).map(
      ([name, list]) =>
        `| ${name} | ${[0.5, 0.95, 0.99, 0.99999].map((share) => at(list, share)).join(' | ')} |`,
    ),
  ].join('\n');
  console.log(text);
  writeFileSync(join(data, 'live.md'), `${text}\n`);
  return sent.length === expected && at(sent, 0.95) < goal && lost.connections === 0;
}

function open(person: Person): Promise<Page> {
  return new Promise((resolve, reject) => {
    const socket: Page = io(base, {
      path: '/realtime',
      transports: ['websocket'],
      forceNew: true,
      auth: { token: person.token },
      extraHeaders: { origin: 'http://localhost:3100', 'x-forwarded-for': addressOf(person) },
    });
    socket.on('connect_error', reject);
    socket.on('connect', () => {
      const { orgId, projectId } = person;
      void (async () => {
        for (const place of [{ orgId }, { orgId, projectId }]) {
          const answer = await socket.emitWithAck('join', place);
          if (!answer.ok) throw new Error(`Could not join: ${answer.code}`);
        }
        await socket.emitWithAck('look', { orgId, projectId });
        resolve(socket);
      })().catch(reject);
    });
  });
}

async function create(person: Person): Promise<string | null> {
  const response = await fetch(`${base}/v1/orgs/${person.orgId}/projects/${person.projectId}/tasks`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${person.token}`,
      'content-type': 'application/json',
      'idempotency-key': randomUUID(),
      'x-forwarded-for': addressOf(person),
    },
    body: JSON.stringify({ title: `Watched during the load test ${Date.now()}` }),
  });
  return response.status === 201 ? ((await response.json()) as { id: string }).id : null;
}
