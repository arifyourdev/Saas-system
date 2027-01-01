/**
 * `pnpm test:fuzz`: sends thousands of unusual requests to every endpoint of the API description, valid and invalid ones,
 * and checks each answer against that description. Schemathesis invents them. See docs/testing/README.md.
 */
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { setTimeout } from 'node:timers/promises';

import { newWorkspace, register, send, type Person, type Workspace } from './api.ts';
import { administer, startStack, urls } from './stack.ts';

const image =
  'schemathesis/schemathesis:4.36.5@sha256:99257264f68626e01d55a07478fc8a58f4f6a4a09d1899c1ddc5a98fb3239ba4';
const root = join(import.meta.dirname, '../../..');
const folder = join(root, 'apps/web/test-results/fuzz');

type Body = Record<string, any>;
type Things = Awaited<ReturnType<typeof make>>;
/** Where values go, such as `path.taskId` or `body.roleId`, and which are possible. */
type Values = Record<string, string[]>;

/** Something of every kind in one project, so that requests reach further than "not found". */
async function make({ call }: Workspace, name: string, people: string[]) {
  const id = (body: Body) => body['id'] as string;
  const three = async (path: string, body: (n: number) => Body) =>
    await Promise.all([1, 2, 3].map((n) => call('POST', path, body(n))));
  const named = (n: number) => ({ name: `${name} ${n}` });
  const [projectId, all] = [id(await call('POST', '/projects', { name })), await call('GET', '/roles')];
  const roles = (scope: string) =>
    (all['data'] as Body[]).filter((role) => role['scope'] === scope && role['name'] !== 'Owner').map(id);
  const project = `/projects/${projectId}`;
  const tasks = (await three(`${project}/tasks`, (n) => ({ title: `${name} ${n}` }))).map(id);
  const task = `/tasks/${tasks[0] ?? ''}`;

  const run = await call('POST', '/ai/runs', { feature: 'planning', projectId, text: 'Book the hall.' });
  const conversation = run['conversationId'] as string;
  const suggested = async () =>
    (await call('GET', `/ai/conversations/${conversation}`))['runs'][0].proposalIds as string[];
  const deadline = Date.now() + 60_000;
  while (!(await suggested()).length) {
    if (Date.now() > deadline) throw new Error('The assistant did not suggest a plan in a minute');
    await setTimeout(500);
  }
  return {
    ...{ people, projects: [projectId], tasks },
    orgRoles: roles('org'),
    projectRoles: roles('project'),
    ownRoles: (await three('/roles', (n) => ({ ...named(n), scope: 'org', permissions: ['org.read'] }))).map(
      id,
    ),
    invitations: (
      await three('/invitations', (n) => ({ email: `${name}.${n}@example.test`, roleId: roles('org')[0] }))
    ).map(id),
    teams: (await three('/teams', named)).map(id),
    labels: (await three('/labels', (n) => ({ ...named(n), color: '#112233' }))).map(id),
    milestones: (await three(`${project}/milestones`, named)).map(id),
    statuses: ((await call('GET', `${project}/statuses`))['data'] as Body[]).map(id),
    comments: (await three(`${task}/comments`, (n) => ({ body: `${name} ${n}` }))).map(id),
    attachments: (
      await three(`${task}/attachments`, (n) => ({ fileName: `${name} ${n}.txt`, sizeBytes: 10 }))
    ).map((body) => id(body['attachment'] as Body)),
    assistant: {
      conversations: [conversation],
      runs: [id(run)],
      proposals: await suggested(),
      preferences: (await three('/ai/preferences', (n) => ({ content: `${name} ${n}` }))).map(id),
    },
  };
}

const inPaths = (things: Things): Values => ({
  'path.projectId': things.projects,
  'path.taskId': things.tasks,
  'path.blockerId': things.tasks,
  'path.userId': things.people,
  'path.labelId': things.labels,
  'path.teamId': things.teams,
  'path.milestoneId': things.milestones,
  'path.statusId': things.statuses,
  'path.commentId': things.comments,
  'path.attachmentId': things.attachments,
  'path.roleId': things.ownRoles,
  'path.invitationId': things.invitations,
});

const inside = (things: Things): Values => ({
  // For a random version the answer is that someone else was faster, and for a key used before, the first answer.
  'header.If-Match': ['"1"', '"2"', '"3"'],
  'header.Idempotency-Key': Array.from({ length: 2_000 }, () => randomUUID()),
  // The end of a page sorted by time, ID, name or number. Lists have to refuse the cursors of others.
  'query.cursor': ['2026-12-01 08:00:00+00', randomUUID(), 'Harbour', '2'].map((position) =>
    Buffer.from(JSON.stringify({ position, id: randomUUID() })).toString('base64url'),
  ),
  'query.projectId': things.projects,
  'query.statusId': things.statuses,
  'query.moveTo': things.statuses,
  'query.labelId': things.labels,
  'query.assignee': [...things.people, 'me', 'none'],
  'body.projectId': things.projects,
  'body.leadUserId': things.people,
  'body.statusId': things.statuses,
  'body.statusIds[*]': things.statuses,
  'body.parentId': things.tasks,
  'body.beforeTaskId': things.tasks,
  'body.assigneeUserId': things.people,
  'body.mentionedUserIds[*]': things.people,
  'body.milestoneId': things.milestones,
  'body.labelIds[*]': things.labels,
  'body.changes[*].taskId': things.tasks,
  'body.changes[*].assigneeUserId': things.people,
});

interface Known {
  token: string;
  orgId: string;
  kept: Things;
  spare: Things;
  doomed: Things & { project: string; session: string };
  /** For changes that would spoil what the others need. */
  changed: { project: string; person: string };
}

function settings({ token, orgId, kept, spare, doomed, changed }: Known): string {
  const toml = (value: unknown) => JSON.stringify(value); // the same for texts and lists of them
  const lists: string[] = [];
  const pairs = (values: Values, probability: number) =>
    Object.entries(values).map(([place, choices]) => {
      const name = `list-${lists.length}`;
      lists.push(`[dictionaries.${name}]\nvalues = ${toml(choices)}`);
      return `${toml(place)} = { dictionary = "${name}", probability = ${probability} }`;
    });
  const use = (always: Values, often: Values = {}) =>
    `parameters = { ${[...pairs(always, 1), ...pairs(often, 0.8)].join(', ')} }`;
  const statuses = (check: string, allowed: string[]) =>
    `checks.${check}.expected-statuses = ${toml(allowed)}`;
  /** For operations by their name, such as `GET /v1/orgs`. Of two rules that match, the first decides. */
  const rule = (name: string[] | RegExp, ...lines: string[]) =>
    [
      '[[operations]]',
      name instanceof RegExp ? `include-name-regex = ${toml(name.source)}` : `include-name = ${toml(name)}`,
      ...lines,
    ].join('\n');

  // Valid by its form, a request can still be refused by a rule, but rarely with "this field is invalid".
  const refusals = ['401', '402', '403', '404', '409', '412', '422', '428', '429'];
  const mayBeInvalid = statuses('positive_data_acceptance', ['2xx', '400', ...refusals, '503']);
  const org = '/v1/orgs/{orgId}';
  const [project, member] = [`${org}/projects/{projectId}`, `${org}/members/{userId}`];
  const [often, paths] = [inside(kept), inPaths(kept)];
  // Asked to delete what was made just before, it still deletes one of the things made for that.
  const deleted = 'checks.ensure_resource_availability.enabled = false';
  const rules = [
    // These end the organization, the membership or the session that all others need.
    rule([`DELETE ${org}`, `DELETE ${org}/me`, 'DELETE /v1/me/sessions'], 'enabled = false'),
    rule(['DELETE /v1/me/sessions/{sessionId}'], use({ 'path.sessionId': [doomed.session] })),
    rule([`PATCH ${project}`], use({ 'path.projectId': [changed.project] }, often)),
    rule([`PATCH ${member}`], use({ 'path.userId': [changed.person] }, often)),
    rule(
      [`PUT ${member}/role`],
      use({ 'path.userId': [changed.person] }, { ...often, 'body.roleId': kept.orgRoles }),
    ),
    rule([`POST ${org}/invitations`], use({}, { ...often, 'body.roleId': kept.orgRoles })),
    rule(
      /^PUT .*\/projects\/\{projectId\}\/(members|teams)\//,
      use(paths, { ...often, 'body.roleId': kept.projectRoles }),
    ),
    rule(/^DELETE .*\/ai\/conversations\//, use({ 'path.id': spare.assistant.conversations })),
    rule(/^DELETE .*\/ai\/preferences\//, use({ 'path.id': spare.assistant.preferences })),
    rule(/\/ai\/conversations\//, use({ 'path.id': kept.assistant.conversations }, often)),
    rule(/\/ai\/runs\//, use({ 'path.id': kept.assistant.runs }, often)),
    rule(/\/ai\/proposals\//, use({ 'path.id': kept.assistant.proposals }, often)),
    // The parts of a thing are deleted elsewhere than the thing itself, or none would be left. A project comes with all.
    rule([`DELETE ${project}`], use({ 'path.projectId': [doomed.project] }), deleted),
    rule(/^DELETE \/v1\/orgs\/\{orgId\}\/\w+\/\{\w+\}$/, use(inPaths(doomed)), deleted),
    rule(/^DELETE /, use(inPaths(spare), { 'query.moveTo': spare.statuses })),
    // Nothing is sold here: there is no key for Stripe.
    rule(/\/billing\//, statuses('not_a_server_error', ['2xx', '4xx', '503'])),
    // Their form does not tell whether a cursor fits the list, a link from an email exists or a password has leaked.
    rule(/^GET |\/auth\/|\/invitations|\/me\/password$|\/roles/, mayBeInvalid),
    // The same for an unknown time zone, and for a file name of spaces alone.
    rule([`PATCH ${org}`, `POST ${org}/tasks/{taskId}/attachments`], mayBeInvalid),
  ];
  return [
    'seed = 1',
    'generation.max-examples = 40',
    'generation.allow-x00 = false', // They cannot be stored. All other tests of texts would end there.
    `headers.Origin = ${toml(urls.web)}`,
    `auth.openapi.bearer.bearer = ${toml(token)}`,
    'checks.unsupported_method.enabled = false', // Another method is another endpoint here: 404 instead of 405.
    statuses('positive_data_acceptance', ['2xx', ...refusals, '503']),
    statuses('negative_data_rejection', ['400', '413', '415', ...refusals]),
    statuses('missing_required_header', ['400', ...refusals]),
    use({ 'path.orgId': [orgId], ...paths }, often),
    ...lists,
    ...rules,
  ].join('\n\n');
}

/** Signs in once more and returns the ID of that session. */
async function otherSession({ email, password, token }: Person): Promise<string> {
  await send('POST', '/auth/login', { email, password });
  const { data } = (await send('GET', '/me/sessions', undefined, token)).body;
  return (data as Body[]).find((session) => !session['current'])?.['id'] as string;
}

const stop = await startStack();
try {
  const [owner, changed, removed] = [await register('Olivia'), await register('Ben'), await register('Cleo')];
  const work = await newWorkspace(owner, [changed, removed]);
  // Thousands of requests and projects are more than any plan allows.
  await administer(
    `insert into core.limit_overrides (org_id, metric, max_value, reason)
     select '${work.orgId}', metric, null, 'fuzz test' from core.plan_limits where plan_key = 'free'`,
  );
  const [kept, spare, doomed] = await Promise.all([
    make(work, 'Kept', [owner.id, changed.id]),
    make(work, 'Spare', [removed.id]),
    make(work, 'Doomed', [removed.id]),
  ]);
  const project = async (name: string) => (await work.call('POST', '/projects', { name }))['id'] as string;
  mkdirSync(folder, { recursive: true });
  writeFileSync(
    join(folder, 'schemathesis.toml'),
    settings({
      ...{ token: owner.token, orgId: work.orgId, kept, spare },
      doomed: { ...doomed, project: await project('Gone'), session: await otherSession(owner) },
      changed: { project: await project('Changed'), person: changed.id },
    }),
  );
  // On Linux it writes into our folder, so it needs to be the person who runs this.
  const user = process.getuid && process.getgid ? ['--user', `${process.getuid()}:${process.getgid()}`] : [];
  const container = ['run', '--rm', ...user, '--add-host', 'host.docker.internal:host-gateway'];
  const files = ['-v', `${join(root, 'docs/api')}:/api:ro`, '-v', `${folder}:/fuzz`, '-w', '/fuzz'];
  const url = urls.api.replace('localhost', 'host.docker.internal');
  // Docker Desktop loses a connection now and then.
  const options = ['--url', url, '--workers', '4', '--request-retries', '2', ...process.argv.slice(2)];
  const child = spawn('docker', [...container, ...files, image, 'run', '/api/openapi.json', ...options], {
    stdio: 'inherit',
  });
  process.exitCode = await new Promise<number>((resolve) =>
    child.once('exit', (code) => {
      resolve(code ?? 1);
    }),
  );
} finally {
  await stop();
}
