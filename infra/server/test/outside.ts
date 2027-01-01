/**
 * Runs on the computer outside, in the service of rehearsal.ts.
 *
 *   request   sends one request, described on standard input, and prints the answer
 *   visit     many people use the product until standard input ends; then it prints what they noticed
 */
import { setDefaultResultOrder } from 'node:dns';
import { setDefaultAutoSelectFamily } from 'node:net';
import { text } from 'node:stream/consumers';

export interface Question {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  /** Which kind of address to use. Without it, either. */
  family?: 4 | 6;
  /** Sent as a form with one file, as browsers do for uploads. */
  form?: { fields: Record<string, string>; file: string };
}

export interface Answer {
  status: number;
  headers: Record<string, string>;
  text: string;
}

export interface Visit {
  requests: number;
  /** Broken connections that a browser would try again by itself. */
  repeated: number;
  failures: string[];
  /** In the order in which they answered. Twice the same one means that it went back and forth. */
  versions: string[];
  slowestMs: number;
  /** How often live updates had to connect again, and how long that took at most. */
  reconnected: number;
  longestSilenceMs: number;
}

async function request({ url, form, family, ...rest }: Question): Promise<Answer> {
  if (family) {
    setDefaultResultOrder(`ipv${family}first`);
    setDefaultAutoSelectFamily(false);
  }
  let body: FormData | undefined;
  if (form) {
    body = new FormData();
    for (const [name, value] of Object.entries(form.fields)) body.append(name, value);
    body.append('file', new Blob([form.file]));
  }
  const response = await fetch(url, { redirect: 'manual', ...rest, ...(body && { body }) });
  return {
    status: response.status,
    headers: Object.fromEntries(response.headers),
    text: await response.text(),
  };
}

const wait = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

async function visit(site: string, token: string, paths: string[]): Promise<Visit> {
  const result: Visit = {
    requests: 0,
    repeated: 0,
    failures: [],
    versions: [],
    slowestMs: 0,
    reconnected: 0,
    longestSilenceMs: 0,
  };
  let over = false;
  const goesOn = (): boolean => !over;
  void text(process.stdin).then(() => (over = true));

  const ask = async (path: string, again = false): Promise<void> => {
    const began = Date.now();
    result.requests++;
    try {
      const response = await fetch(`${site}${path}`, { signal: AbortSignal.timeout(20_000) });
      const content = await response.text();
      if (response.status !== 200)
        result.failures.push(`${path} ${response.status} after ${Date.now() - began} ms`);
      const version = path === '/health' ? /"version":"(.)/.exec(content)?.[1] : undefined;
      if (version && version !== result.versions.at(-1)) result.versions.push(version);
      result.slowestMs = Math.max(result.slowestMs, Date.now() - began);
    } catch (error) {
      const reason =
        error instanceof Error ? ((error.cause as Error | undefined)?.message ?? error.message) : '';
      // A server may close a connection in the moment in which it is used again. Browsers then just open another one.
      if (again) result.failures.push(`${path} ${reason}`);
      else {
        result.repeated++;
        await ask(path, true);
      }
    }
  };

  /** One browser with live updates, as socket.io-client connects it. */
  const live = async (): Promise<void> => {
    let lost: number | undefined;
    while (goesOn()) {
      await new Promise<void>((resolve) => {
        const socket = new WebSocket(`${site.replace('https', 'wss')}/realtime/?EIO=4&transport=websocket`);
        const check = setInterval(() => {
          if (over) socket.close();
        }, 200);
        socket.onmessage = ({ data }: { data: string }) => {
          if (data.startsWith('0')) socket.send(`40${JSON.stringify({ token })}`);
          else if (data === '2') socket.send('3');
          else if (data.startsWith('40')) {
            if (lost !== undefined) {
              result.reconnected++;
              result.longestSilenceMs = Math.max(result.longestSilenceMs, Date.now() - lost);
            }
            lost = undefined;
          } else if (data.startsWith('44')) result.failures.push(`live updates refused: ${data}`);
        };
        socket.onclose = () => {
          clearInterval(check);
          lost ??= Date.now();
          resolve();
        };
      });
      if (goesOn()) await wait(100);
    }
  };

  const connected = live();
  const open = new Set<Promise<void>>();
  for (let i = 0; goesOn(); i++) {
    const one = ask(paths[i % paths.length] ?? '/').finally(() => open.delete(one));
    open.add(one);
    await wait(15);
  }
  await Promise.all([...open, connected]);
  return result;
}

if (process.argv[2] === 'visit') {
  const [site = '', token = '', ...paths] = process.argv.slice(3);
  console.log(JSON.stringify(await visit(site, token, paths)));
} else {
  console.log(JSON.stringify(await request(JSON.parse(await text(process.stdin)) as Question)));
}
