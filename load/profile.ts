import { execFile } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';

import { composeLoud, data } from './environment.ts';

const run = promisify(execFile);

interface Profile {
  nodes: { id: number; callFrame: { functionName: string; url: string }; children?: number[] }[];
  samples: number[];
  timeDeltas: number[];
}

const container = 'saas-load-profiled';
const seconds = 20;

/**
 * Sends all requests to one more API server that records what it spends its processor time on. The first seconds are
 * included, so use enough requests to make starting up small in comparison.
 */
export async function profile(rate: number): Promise<void> {
  const folder = join(data, 'profile');
  rmSync(folder, { recursive: true, force: true });
  mkdirSync(folder, { recursive: true });
  const node = ['--cpu-prof', '--cpu-prof-dir=/profile', 'dist/main-api.js'];
  const server = ['run', '-d', '--no-deps', '--user', '0', '--name', container, '-v', `${folder}:/profile`];
  await must(...server, 'api', ...node);
  try {
    const settings = [`RATE=${rate}`, `FOR=${seconds}s`, `BASE=http://${container}:3000`];
    await composeLoud(
      ...['run', '--rm', ...settings.flatMap((setting) => ['-e', setting])],
      ...['k6', 'run', '--quiet', 'k6/work.ts'],
    );
  } finally {
    // It writes the profile when it ends.
    await run('docker', ['stop', '-t', '30', container]);
    await run('docker', ['rm', container]);
  }
  const [file] = readdirSync(folder);
  if (!file) throw new Error('The server wrote no profile');
  print(JSON.parse(readFileSync(join(folder, file), 'utf8')) as Profile, rate * seconds);
}

function print({ nodes, samples, timeDeltas }: Profile, requests: number): void {
  const own = new Map<number, number>();
  samples.forEach((id, i) => own.set(id, (own.get(id) ?? 0) + (timeDeltas[i] ?? 0) / 1000));
  const byId = new Map(nodes.map((node) => [node.id, node]));
  const idle = new Set(['(idle)', '(program)', '(root)']);
  const total = nodes.reduce(
    (sum, node) => sum + (idle.has(node.callFrame.functionName) ? 0 : (own.get(node.id) ?? 0)),
    0,
  );
  const from = (url: string) =>
    /node_modules\/(?:\.pnpm\/[^/]+\/node_modules\/)?((?:@[^/]+\/)?[^/]+)/.exec(
      url.replaceAll('\\', '/'),
    )?.[1] ?? (url.startsWith('node:') ? 'Node.js' : url ? 'our code' : 'engine and garbage collection');

  const table = (title: string, sums: Map<string, number>, count: number) => {
    console.log(`\n${title}\nshare | ms for each request`);
    for (const [name, ms] of [...sums].sort((a, b) => b[1] - a[1]).slice(0, count))
      console.log(`${((100 * ms) / total).toFixed(1).padStart(5)} | ${(ms / requests).toFixed(2)} | ${name}`);
  };
  const sumBy = (label: (node: Profile['nodes'][number]) => string) => {
    const sums = new Map<string, number>();
    for (const node of nodes) {
      const { functionName } = node.callFrame;
      if (!idle.has(functionName))
        sums.set(label(node), (sums.get(label(node)) ?? 0) + (own.get(node.id) ?? 0));
    }
    return sums;
  };
  /** Time in a function and in everything it calls. A function that calls itself is counted once. */
  const inclusive = new Map<string, number>();
  const visit = (id: number, above: ReadonlySet<string>): number => {
    const node = byId.get(id);
    if (!node) return 0;
    const { functionName, url } = node.callFrame;
    const name = `${functionName || '(anonymous)'} ${from(url)} ${url.split('/').at(-1) ?? ''}`;
    const inside = new Set(above).add(name);
    let sum = idle.has(functionName) ? 0 : (own.get(id) ?? 0);
    for (const child of node.children ?? []) sum += visit(child, inside);
    if (!above.has(name) && url) inclusive.set(name, (inclusive.get(name) ?? 0) + sum);
    return sum;
  };
  visit(nodes[0]?.id ?? 1, new Set());

  console.log(`\n${(total / requests).toFixed(1)} ms of processor time for each request`);
  table(
    'By package',
    sumBy((node) => from(node.callFrame.url)),
    22,
  );
  table(
    'By function',
    sumBy((node) => `${node.callFrame.functionName} ${from(node.callFrame.url)}`),
    30,
  );
  table('With everything they call', inclusive, 70);
}

async function must(...args: string[]): Promise<void> {
  if ((await composeLoud(...args)) !== 0) throw new Error(`docker compose ${args[0] ?? ''} failed`);
}
