/**
 * People at work, as the API sees them: mostly boards and tasks, one request in ten changes something. Requests arrive at
 * a fixed rate whether or not earlier ones were answered, as they do from thousands of independent people. A test that
 * waits for answers would slow down together with the server and hide that it is overloaded.
 */
import { check } from 'k6';
import exec from 'k6/execution';
import { Counter } from 'k6/metrics';
import http, { type RefinedParams, type Response, type ResponseType } from 'k6/http';
import type { Options, Scenario } from 'k6/options';

import { addressOf, any, base, password, somebody, type Person } from './people.ts';

/** How many of 1,000 requests ask for this, and for what in the organization. */
const reads: Record<string, [share: number, path: (person: Person) => string]> = {
  // Opened, and read again whenever somebody else changes a task on it.
  board: [300, (p) => `projects/${p.projectId}/board`],
  project: [80, (p) => `projects/${p.projectId}`],
  task: [100, (p) => `tasks/${any(p.tasks)}`],
  comments: [50, (p) => `tasks/${any(p.tasks)}/comments?limit=50`],
  'task-activity': [40, (p) => `tasks/${any(p.tasks)}/activity`],
  files: [40, (p) => `tasks/${any(p.tasks)}/attachments`],
  unread: [60, () => 'notifications/unread-count'],
  me: [50, () => 'me'],
  'my-tasks': [40, () => 'tasks?assignee=me&closed=false&sort=dueDate&limit=25'],
  'task-list': [40, (p) => `tasks?projectId=${p.projectId}&closed=false&sort=-createdAt&limit=50`],
  projects: [20, () => 'projects?limit=20'],
  statuses: [20, (p) => `projects/${p.projectId}/statuses`],
  'project-members': [20, (p) => `projects/${p.projectId}/members?limit=100`],
  search: [20, () => `tasks?q=${any(['invoice', 'login%20export', 'webhook', 'kraken'])}&limit=7`],
  summary: [10, (p) => `projects/${p.projectId}/summary`],
  'project-activity': [10, (p) => `projects/${p.projectId}/activity`],
};
/** An edit takes two requests: the task as it is now, and the change. */
const writes: Record<string, [share: number, send: (person: Person) => void]> = {
  move: [40, move],
  comment: [30, comment],
  edit: [15, edit],
  create: [15, create],
};
const signInsPerSecond = 1;

const conflicts = new Counter('conflicts');
const limited = new Counter('limited');
/** What the greedy organization got: an answer, the limit of its plan, or "too much at once". */
const greed = {
  200: new Counter('greedy_200'),
  429: new Counter('greedy_429'),
  503: new Counter('greedy_503'),
};

const names = [...Object.keys(reads), ...Object.keys(writes), 'sign-in', 'refresh'];
const goal = (name: string) => (name === 'sign-in' ? 1000 : name in writes ? 300 : 200);

/** `RATE=600 FOR=1m`, or stages such as `STAGES=600:20s,1200:1s,1200:20s`, each a rate and how long it takes to get there. */
const rate = Number(__ENV['RATE'] ?? 100);
const stages = (__ENV['STAGES'] ?? '')
  .split(',')
  .filter(Boolean)
  .map((stage) => {
    const [target = '0', duration = '10s'] = stage.split(':');
    return { target: Number(target), duration };
  });
/**
 * `GREEDY=300`: so many requests a second for the costliest report, all from the largest organization. The others work as
 * usual, and the figures are about them. They should hardly notice.
 */
const greedy = Number(__ENV['GREEDY'] ?? 0);
const vus = { preAllocatedVUs: 300, maxVUs: Number(__ENV['MAX_WAITING'] ?? 3000) };
const duration = __ENV['FOR'] ?? '1m';
/**
 * Before what is measured, the rate grows to the wanted one. Nobody gets 600 requests a second out of nothing, and in
 * the first seconds k6 itself is slow, because it starts hundreds of virtual people.
 */
const warmUp = 20;
const startRate = Math.ceil((stages[0]?.target ?? rate) / 10);
const arrivals: Scenario = {
  executor: 'ramping-arrival-rate',
  exec: 'work',
  startRate,
  stages: [
    { target: stages[0]?.target ?? rate, duration: `${warmUp}s` },
    ...(stages.length > 0 ? stages : [{ target: rate, duration }]),
  ],
  ...vus,
};

export const options: Options = {
  scenarios: {
    work: arrivals,
    ...(greedy > 0 && {
      greedy: {
        executor: 'constant-arrival-rate',
        exec: 'askTooMuch',
        rate: greedy,
        startTime: `${warmUp}s`,
        duration,
        ...vus,
      },
    }),
    ...(stages.length === 0 && {
      signIns: {
        executor: 'constant-arrival-rate',
        exec: 'signIn',
        rate: signInsPerSecond,
        startTime: `${warmUp}s`,
        duration,
        preAllocatedVUs: 10,
        maxVUs: 50,
      },
    }),
  },
  summaryTrendStats: ['count', 'avg', 'med', 'p(95)', 'p(99)', 'max'],
  // Figures by name only exist where there is a goal. The goals are those of docs/architecture/01-requirements.md.
  thresholds: {
    'http_req_duration{kind:read}': ['p(95)<200'],
    'http_req_duration{kind:write}': ['p(95)<300'],
    ...Object.fromEntries(names.map((name) => [`http_req_duration{name:${name}}`, [`p(95)<${goal(name)}`]])),
    'http_req_failed{phase:work}': ['rate<0.001'],
    'http_reqs{phase:work}': ['count>0'],
    dropped_iterations: ['count<1'],
  },
};
// A conflict is the right answer when two people change the same task.
http.setResponseCallback(http.expectedStatuses({ min: 200, max: 299 }, 409, 412));

const all = [...Object.entries(reads), ...Object.entries(writes)];
const total = all.reduce((sum, [, [share]]) => sum + share, 0);
export function work(): void {
  const person = greedy > 0 ? somebodyOf((plan) => plan !== 'enterprise') : somebody();
  let at = Math.random() * total;
  for (const [name, [share, path]] of Object.entries(reads)) {
    at -= share;
    if (at < 0) {
      note(http.get(of(person, path(person)), params(person, name)), 200);
      return;
    }
  }
  for (const [share, send] of Object.values(writes)) {
    at -= share;
    if (at < 0) {
      send(person);
      return;
    }
  }
}

/** Only the largest organization has this plan. */
export function askTooMuch(): void {
  const person = somebodyOf((plan) => plan === 'enterprise');
  const { status } = http.get(of(person, `projects/${person.projectId}/summary`), {
    ...params(person, 'greedy'),
    tags: { name: 'greedy', phase: 'greedy' },
  });
  if (status in greed) greed[status as keyof typeof greed].add(1);
}
function somebodyOf(fits: (plan: Person['plan']) => boolean): Person {
  for (;;) {
    const person = somebody();
    if (fits(person.plan)) return person;
  }
}

function params(
  person: Person,
  name: string,
  extra: Record<string, string> = {},
  responseType: ResponseType = 'none',
) {
  return {
    headers: {
      authorization: `Bearer ${person.token}`,
      'x-forwarded-for': addressOf(person),
      'accept-encoding': 'gzip',
      ...extra,
    },
    tags: tagsOf(name),
    responseType,
  } satisfies RefinedParams<ResponseType>;
}
/** What happens during the warm-up has no name, so that it does not count. */
function tagsOf(name: string): Record<string, string> {
  if (exec.instance.currentTestRunDuration < warmUp * 1000) return { name: 'warm-up', phase: 'warm-up' };
  const kind = name in reads ? 'read' : name in writes ? 'write' : 'session';
  return { name, kind, phase: 'work' };
}
const of = (person: Person, path: string) => `${base}/v1/orgs/${person.orgId}/${path}`;

function send(person: Person, name: string, path: string, body: object, status: number): void {
  // As the web app does, so that a repeated request changes nothing twice.
  const headers = {
    'content-type': 'application/json',
    'idempotency-key': `load-${__VU}-${Date.now()}-${Math.random()}`,
  };
  note(http.post(of(person, path), JSON.stringify(body), params(person, name, headers)), status);
}

function move(person: Person): void {
  send(person, 'move', `tasks/${any(person.tasks)}/move`, { statusId: any(person.statuses) }, 200);
}
function comment(person: Person): void {
  send(person, 'comment', `tasks/${any(person.tasks)}/comments`, { body: `Checked at ${Date.now()}.` }, 201);
}
function create(person: Person): void {
  send(
    person,
    'create',
    `projects/${person.projectId}/tasks`,
    { title: `Written during the load test ${Date.now()}` },
    201,
  );
}
function edit(person: Person): void {
  const url = of(person, `tasks/${any(person.tasks)}`);
  const before = http.get(url, params(person, 'task', {}, 'text'));
  note(before, 200);
  if (before.status !== 200) return;
  const headers = {
    'content-type': 'application/json',
    'if-match': `"${(before.json() as { version: number }).version}"`,
  };
  const body = JSON.stringify({ priority: any(['none', 'low', 'medium', 'high']) });
  note(http.patch(url, body, params(person, 'edit', headers)), 200);
}

/** Signs in with a password, which costs far more than any other request, and renews the session once. */
export function signIn(): void {
  const person = somebody();
  const headers = { origin: 'http://localhost:3100', 'x-forwarded-for': addressOf(person) };
  const body = JSON.stringify({ email: person.email, password });
  const answer = http.post(`${base}/v1/auth/login`, body, {
    headers: { ...headers, 'content-type': 'application/json' },
    tags: tagsOf('sign-in'),
  });
  note(answer, 200);
  // Browsers send these cookies only over HTTPS, and so does k6, unless they are written by hand.
  const cookie = Object.entries(answer.cookies)
    .map(([name, [first]]) => `${name}=${first?.value ?? ''}`)
    .join('; ');
  note(
    http.post(`${base}/v1/auth/refresh`, null, {
      headers: { ...headers, cookie },
      tags: tagsOf('refresh'),
    }),
    200,
  );
}

function note(response: Response, status: number): void {
  if (response.status === 409 || response.status === 412) conflicts.add(1);
  else if (response.status === 429) limited.add(1);
  else check(response, { answered: (r) => r.status === status });
}

export function handleSummary(summary: object): Record<string, string> {
  return { '.data/summary.json': JSON.stringify(summary) };
}
