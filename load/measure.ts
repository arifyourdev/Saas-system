import { execFile } from 'node:child_process';
import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { promisify } from 'node:util';

import { compose, composeLoud, data, sql } from './environment.ts';

const run = promisify(execFile);

/** As in k6/work.ts. */
const warmUp = 20;

interface Metric {
  values: Record<string, number>;
  thresholds?: Record<string, { ok: boolean }>;
}

/** Runs one k6 script and prints what people would have noticed, what the servers did, and which queries cost most. */
export async function measure(script: string, settings: string[]): Promise<number> {
  const summary = join(data, 'summary.json');
  rmSync(summary, { force: true });
  await sql('checkpoint');
  const busy = new Load();
  const watching = busy.watch();
  const before = sleep(warmUp * 1000).then(async () => {
    await sql('select pg_stat_statements_reset()');
    return await written();
  });
  const quiet = ['--quiet', '--log-output=stderr'];
  const code = await composeLoud(
    ...[
      'run',
      '--rm',
      ...settings.flatMap((setting) => ['-e', setting]),
      'k6',
      'run',
      ...quiet,
      `k6/${script}.ts`,
    ],
  );
  busy.stop();
  await watching;
  const [logBefore = 0, writtenBefore = 0] = await before;
  const { metrics, state } = JSON.parse(readFileSync(summary, 'utf8')) as {
    metrics: Record<string, Metric>;
    state: { testRunDurationMs: number };
  };
  const seconds = state.testRunDurationMs / 1000 - warmUp;
  const report: string[] = [];
  const say = (line = '') => report.push(line);
  const value = (name: string, key: string) => metrics[name]?.values[key] ?? 0;

  say(
    `${script} ${settings.join(' ')}: ${seconds.toFixed(0)} s, ${(value('http_reqs{phase:work}', 'count') / seconds).toFixed(0)} requests/s`,
  );
  say(
    `failed ${(value('http_req_failed{phase:work}', 'rate') * 100).toFixed(3)}% (${value('http_req_failed{phase:work}', 'passes')}), ` +
      `not sent ${value('dropped_iterations', 'count')}, limited ${value('limited', 'count')}, conflicts ${value('conflicts', 'count')}`,
  );
  const greedy = [200, 429, 503].map((status) => value(`greedy_${status}`, 'count'));
  if (greedy.some((count) => count > 0)) {
    say(
      `greedy organization: ${greedy[0]} answered, ${greedy[1]} over its plan, ${greedy[2]} too much at once`,
    );
  }
  say();
  say('| Request | Count | Median ms | p95 | p99 | Slowest | |');
  say('|---|---|---|---|---|---|---|');
  for (const [name, { values, thresholds = {} }] of Object.entries(metrics)) {
    const label = /^http_req_duration\{(?:name|kind):(.+)\}$/.exec(name)?.[1];
    if (!label || !values['count']) continue;
    const cells = ['med', 'p(95)', 'p(99)', 'max'].map((key) => (values[key] ?? 0).toFixed(0));
    const ok = Object.values(thresholds).every((threshold) => threshold.ok);
    say(`| ${label} | ${values['count']} | ${cells.join(' | ')} | ${ok ? '' : 'over'} |`);
  }
  say();
  for (const line of busy.lines()) say(line);
  const [logAfter = 0, writtenAfter = 0] = await written();
  say(
    `database: ${((writtenAfter - writtenBefore) / seconds).toFixed(0)} rows changed/s, ` +
      `log ${((logAfter - logBefore) / seconds / 1024).toFixed(0)} kB/s`,
  );
  say();
  say(await costliest(seconds));
  const text = report.join('\n');
  console.log(text);
  writeFileSync(
    join(data, `${script}-${new Date().toISOString().slice(0, 19).replaceAll(':', '')}.md`),
    `${text}\n`,
  );
  return code;
}

async function written(): Promise<number[]> {
  const row = await sql(
    `select pg_wal_lsn_diff(pg_current_wal_lsn(), '0/0'), tup_inserted + tup_updated + tup_deleted from pg_stat_database where datname = 'saas'`,
  );
  return row.split('|').map(Number);
}

async function costliest(seconds: number): Promise<string> {
  const rows = await sql(`
    select round(100 * (total_exec_time + total_plan_time) / sum(total_exec_time + total_plan_time) over ()), round((calls / ${seconds})::numeric, 1),
      round(mean_plan_time::numeric, 2),
      round(mean_exec_time::numeric, 2), round(stddev_exec_time::numeric, 2),
      left(regexp_replace(query, '\\s+', ' ', 'g'), 150)
    from pg_stat_statements where dbid = (select oid from pg_database where datname = 'saas')
    order by total_exec_time + total_plan_time desc limit 14`);
  return ['share | calls/s | plan ms | run ms | spread | query', ...rows.split('\n')].join('\n');
}

/** Processor and memory of every container, while something runs. */
class Load {
  readonly #seen = new Map<string, { cpu: number[]; memory: number }>();
  #going = true;

  async watch(): Promise<void> {
    const ids = (await compose('ps', '-q')).trim().split('\n');
    await sleep(warmUp * 1000);
    while (this.#going) {
      const format = '{{.Name}} {{.CPUPerc}} {{.MemUsage}}';
      const { stdout } = await run('docker', ['stats', '--no-stream', '--format', format, ...ids]).catch(
        () => ({ stdout: '' }),
      );
      for (const line of stdout.trim().split('\n')) {
        const [name = '', cpu = '0', memory = '0'] = line.split(' ');
        if (!name) continue;
        const entry = this.#seen.get(name) ?? { cpu: [], memory: 0 };
        this.#seen.set(name, entry);
        entry.cpu.push(parseFloat(cpu));
        entry.memory = Math.max(entry.memory, parseFloat(memory) * (memory.includes('GiB') ? 1024 : 1));
      }
      await sleep(500);
    }
  }

  stop(): void {
    this.#going = false;
  }

  lines(): string[] {
    return [...this.#seen]
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([name, { cpu, memory }]) => {
        const average = cpu.reduce((sum, value) => sum + value, 0) / cpu.length;
        return `${name.replace('saas-load-', '').padEnd(18)} ${average.toFixed(0).padStart(4)}% of a core, at most ${Math.max(...cpu).toFixed(0)}%, ${memory.toFixed(0)} MB`;
      });
  }
}
