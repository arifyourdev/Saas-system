import { randomInt, randomUUID } from 'node:crypto';

import { urls } from './stack.ts';

/** Another address for every request, because the limits for signing in count addresses. */
const address = (): string => `10.${randomInt(256)}.${randomInt(256)}.${randomInt(1, 255)}`;

interface Answer {
  body: Record<string, any>;
  cookies: string[];
}

/** The API as another program would use it, to prepare what a test needs. */
export async function send(
  method: string,
  path: string,
  body?: object,
  token?: string,
  version?: number,
): Promise<Answer> {
  const response = await fetch(`${urls.api}/v1${path}`, {
    method,
    headers: {
      origin: urls.web,
      'x-forwarded-for': address(),
      ...(body ? { 'content-type': 'application/json' } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...(method === 'POST' ? { 'idempotency-key': randomUUID() } : {}),
      ...(version === undefined ? {} : { 'if-match': `"${version}"` }),
    },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  const text = await response.text();
  if (!response.ok) throw new Error(`${method} ${path} answered ${response.status}: ${text}`);
  return { body: (text ? JSON.parse(text) : {}) as Answer['body'], cookies: response.headers.getSetCookie() };
}

/** The text of the newest email to someone, once it has arrived. */
export async function readEmail(to: string, subject: string): Promise<string> {
  const search = `${urls.mailbox}/api/v1/search?query=${encodeURIComponent(`to:"${to}"`)}`;
  for (let attempt = 0; attempt < 75; attempt++) {
    const { messages } = (await (await fetch(search)).json()) as {
      messages: { ID: string; Subject: string }[];
    };
    const found = messages.find(({ Subject }) => Subject.includes(subject));
    if (found) {
      const message = await fetch(`${urls.mailbox}/api/v1/message/${found.ID}`);
      return ((await message.json()) as { Text: string }).Text;
    }
    await new Promise((resolve) => setTimeout(resolve, 200));
  }
  throw new Error(`No email to ${to} about ${subject}`);
}

export async function linkInEmail(to: string, subject: string): Promise<string> {
  const link = /https?:\/\/\S+#token=[\w-]+/.exec(await readEmail(to, subject))?.[0];
  if (!link) throw new Error('No link in the email');
  return link;
}

export interface Person {
  id: string;
  name: string;
  email: string;
  password: string;
  token: string;
  cookies: string[];
}

export const newEmail = (name: string): string =>
  `${name.toLowerCase().replaceAll(/[^a-z]+/g, '.')}.${randomUUID().slice(0, 8)}@example.test`;

export async function register(name: string): Promise<Person> {
  const email = newEmail(name);
  const password = `four calm rivers ${randomUUID()}`;
  await send('POST', '/auth/register', { email });
  const token = (await linkInEmail(email, 'Finish')).split('#token=')[1];
  const { body, cookies } = await send('POST', '/auth/register/complete', {
    token,
    displayName: name,
    password,
  });
  const me = await send('GET', '/me', undefined, body['accessToken']);
  return { id: me.body['id'], name, email, password, token: body['accessToken'], cookies };
}

export interface Workspace {
  orgId: string;
  projectId: string;
  path: string;
  /** The board of its one project. */
  board: string;
  statuses: Record<string, string>;
  /** Calls the API inside of this organization, as its owner. */
  call: (method: string, path: string, body?: object, version?: number) => Promise<Record<string, any>>;
  addTask: (title: string, more?: object) => Promise<Record<string, any>>;
}

/** An organization with one project, in which the others are developers. */
export async function newWorkspace(owner: Person, others: Person[] = []): Promise<Workspace> {
  const org = await send('POST', '/orgs', { name: 'Harbour Works' }, owner.token);
  const orgId = org.body['id'] as string;
  const call: Workspace['call'] = async (method, path, body, version) =>
    (await send(method, `/orgs/${orgId}${path}`, body, owner.token, version)).body;
  const roles = (await call('GET', '/roles'))['data'] as { id: string; name: string; scope: string }[];
  const roleId = (scope: string, name: string) =>
    roles.find((role) => role.scope === scope && role.name === name)?.id;
  for (const { email, token } of others) {
    await call('POST', '/invitations', { email, roleId: roleId('org', 'Member') });
    const { body } = await send('GET', '/me/invitations', undefined, token);
    await send('POST', `/me/invitations/${body['data'][0].id}/accept`, undefined, token);
  }
  const projectId = (await call('POST', '/projects', { name: 'Website' }))['id'] as string;
  for (const { id } of others) {
    await call('PUT', `/projects/${projectId}/members/${id}`, { roleId: roleId('project', 'Developer') });
  }
  const list = (await call('GET', `/projects/${projectId}/statuses`))['data'] as {
    id: string;
    name: string;
  }[];
  const path = `/orgs/${orgId}`;
  return {
    orgId,
    projectId,
    path,
    board: `${path}/projects/${projectId}/board`,
    statuses: Object.fromEntries(list.map(({ id, name }) => [name, id])),
    call,
    addTask: (title, more = {}) => call('POST', `/projects/${projectId}/tasks`, { title, ...more }),
  };
}
