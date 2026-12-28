import type { Task } from '@saas/contracts';

export const orgId = '0190a000-0000-7000-8000-000000000001';
export const projectId = '0190a000-0000-7000-8000-000000000002';
export const uuid = (n: number): string => `0190a000-0000-7000-8000-${String(n).padStart(12, '0')}`;

/** Looks like a token of the API. Nothing in the browser checks the signature. */
export function tokenFor(userId: string, mark = ''): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString('base64url');
  return `${part({ alg: 'ES256' })}.${part({ sub: userId, mark, name: 'Zoë' })}.signature`;
}

export const json = (status: number, body: unknown, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json', ...headers } });

export const problem = (
  status: number,
  code: string,
  more: object = {},
  headers: Record<string, string> = {},
) => json(status, { type: 'about:blank', title: code, status, code, requestId: 'r-1', ...more }, headers);

export const task = (n: number, statusId = uuid(100)): Task => ({
  ...{ id: uuid(n), projectId, key: `WEB-${n}`, parentId: null, title: `Task ${n}`, priority: 'none' },
  status: { id: statusId, name: 'To do', category: 'todo' },
  ...{ assignee: null, milestoneId: null, labelIds: [], estimate: null, startDate: null, dueDate: null },
  ...{ openBlockers: 0, subtasks: { closed: 0, total: 0 }, completedAt: null, version: 1 },
  ...{ createdAt: '2030-01-01T00:00:00Z', updatedAt: '2030-01-01T00:00:00Z' },
});
