import {
  completeRegistrationSchema,
  notificationTypes,
  registerSchema,
  updateProjectSchema,
  type AuditEntry,
  type Notification,
  type Plan,
} from '@saas/contracts';
import { describe, expect, it } from 'vitest';

import { describeLimits, yearlySaving } from '@/features/billing/plan-text';
import { describeNotification, notificationPath } from '@/features/notifications/notification-text';
import { describeAction, describeDetails } from '@/features/settings/audit-text';
import { describeActivity } from '@/features/tasks/activity-text';
import {
  groupByDue,
  readFilters,
  toTaskQuery,
  withFilters,
  type TaskFilters,
} from '@/features/tasks/filters';
import { insertMention, mentionAt, stillMentioned } from '@/features/tasks/mentions';
import { contentSecurityPolicy } from '@/lib/content-security-policy';
import { explain } from '@/lib/explain';
import { formatAgo, formatBytes, formatDay, formatMoney, today } from '@/lib/format';
import { safePath } from '@/lib/navigation';
import { initials } from '@/ui/avatar';
import { orgId, projectId, uuid } from './support.js';

describe('the address after signing in', () => {
  const origin = 'https://app.test';
  it('is a page of this site', () => {
    expect(safePath('/orgs/1?task=2', origin)).toBe('/orgs/1?task=2');
    expect(safePath(null, origin)).toBe('/start');
  });
  it.each(['https://evil.test', '//evil.test/a', '/\\evil.test', 'javascript:alert(1)', '/\t/evil.test', ''])(
    'is never %j',
    (next) => {
      expect(safePath(next, origin)).toBe('/start');
    },
  );
});

describe('the content security policy', () => {
  const config = {
    appName: 'x',
    apiUrl: 'https://api.test',
    realtimeUrl: 'https://live.test',
    storageUrl: 'https://files.test',
  };
  it('allows scripts only by nonce, and connections only to our own servers', () => {
    const policy = contentSecurityPolicy('abc', config, false);
    expect(policy).toContain("script-src 'nonce-abc' 'strict-dynamic';");
    expect(policy).toContain("connect-src 'self' https://api.test https://files.test wss://live.test;");
    expect(policy).toContain("frame-ancestors 'none'");
    expect(policy).not.toContain('unsafe');
  });
});

describe('filters', () => {
  const params = (text: string) => new URLSearchParams(text);
  it('ignore what makes no sense in an address', () => {
    expect(readFilters(params(`assignee=me&priority=huge&labelId=1&projectId=${projectId}&x=1`))).toEqual({
      assignee: 'me',
      projectId,
    });
  });
  it('change one part of the address and keep the rest', () => {
    expect(withFilters(params('task=1&priority=high'), { priority: null, due: 'week' })).toBe(
      '?task=1&due=week',
    );
    expect(withFilters(params('due=week'), { due: undefined })).toBe('');
  });
  it('ask for open tasks unless told otherwise', () => {
    expect(toTaskQuery({}, '2030-01-31')).toMatchObject({ closed: 'false', sort: '-createdAt' });
    expect(toTaskQuery({ state: 'all' }, '2030-01-31').closed).toBeUndefined();
    expect(toTaskQuery({ state: 'closed', due: 'overdue' }, '2030-02-01')).toMatchObject({
      closed: 'false',
      dueTo: '2030-01-31',
      sort: 'dueDate',
    });
    expect(toTaskQuery({ due: 'week' }, '2030-02-26')).toMatchObject({
      dueFrom: '2030-02-26',
      dueTo: '2030-03-05',
    });
    expect(toTaskQuery({ q: 'grid', sort: 'due' }, '2030-01-31').sort).toBeUndefined();
  });
  it('sort by due date over all projects only what is open', () => {
    const closed = (filters: TaskFilters) =>
      toTaskQuery({ sort: 'due', state: 'all', ...filters }, '2030-01-31').closed;
    expect(closed({})).toBe('false');
    expect(closed({ assignee: 'none' })).toBe('false');
    expect(closed({ assignee: 'me' })).toBeUndefined();
    expect(closed({ projectId: 'any' })).toBeUndefined();
    expect(closed({ q: 'grid' })).toBeUndefined();
  });
  it('sort dates by how pressing they are, and leave out what is empty', () => {
    const due = (...days: (string | null)[]) => days.map((dueDate) => ({ dueDate }));
    expect(
      groupByDue(due('2030-01-30', '2030-01-31', '2030-02-01', '2030-02-07', '2030-02-08'), '2030-01-31'),
    ).toEqual([
      { group: 'overdue', tasks: due('2030-01-30') },
      { group: 'today', tasks: due('2030-01-31') },
      { group: 'week', tasks: due('2030-02-01', '2030-02-07') },
      { group: 'later', tasks: due('2030-02-08') },
    ]);
    expect(groupByDue(due(null), '2030-01-31')).toEqual([{ group: 'later', tasks: due(null) }]);
    expect(groupByDue([], '2030-01-31')).toEqual([]);
  });
});

describe('dates, sizes and money', () => {
  it('keep a day the same day in every time zone', () => {
    expect(formatDay('2030-01-01', new Date('2030-06-01'))).toBe('1 Jan');
    expect(formatDay('2031-01-01', new Date('2030-06-01'))).toBe('1 Jan 2031');
    expect(today(new Date(2030, 0, 5))).toBe('2030-01-05');
  });
  it('say how long ago something was', () => {
    const now = new Date('2030-01-10T12:00:00Z');
    expect(formatAgo('2030-01-10T11:59:30Z', now)).toBe('just now');
    expect(formatAgo('2030-01-10T11:55:00Z', now)).toBe('5 minutes ago');
    expect(formatAgo('2030-01-09T12:00:00Z', now)).toBe('yesterday');
    expect(formatAgo('2029-12-10T12:00:00Z', now)).toBe('10 Dec 2029');
  });
  it('use the smallest unit of each currency', () => {
    expect(formatMoney(1200, 'usd')).toBe('US$12');
    expect(formatMoney(1250, 'eur')).toBe('€12.50');
    expect(formatMoney(1200, 'jpy')).toBe('JP¥1,200');
  });
  it('round sizes', () => {
    expect([0, 1023, 1536, 1024 ** 3].map(formatBytes)).toEqual(['0 B', '1,023 B', '1.5 KB', '1 GB']);
  });
  it('take initials apart as a reader would', () => {
    expect([initials('Ann Maria Kowalski'), initials('  李 '), initials('👩‍💻 Lee'), initials('')]).toEqual([
      'AK',
      '李',
      '👩‍💻L',
      '',
    ]);
  });
});

describe('mentions', () => {
  const ann = { userId: uuid(1), displayName: 'Ann Kowalski' };
  it('start with an @ that is not part of an address', () => {
    expect(mentionAt('Hi @Ann K', 9)).toEqual({ start: 3, query: 'Ann K' });
    expect(mentionAt('mail ann@example', 16)).toBeNull();
    expect(mentionAt('@Ann Kowalski please', 20)).toBeNull();
  });
  it('put the name in place of what was typed', () => {
    expect(insertMention('Hi @an, look', 6, 3, ann)).toEqual(['Hi @Ann Kowalski , look', 17]);
  });
  it('count only while the name is still there', () => {
    expect(stillMentioned('Hi @Ann Kowalski', [ann, ann])).toEqual([ann.userId]);
    expect(stillMentioned('Hi @Ann', [ann])).toEqual([]);
  });
});

describe('what happened to a task', () => {
  it('is told once for each thing that changed', () => {
    const changes = {
      status: ['To do', 'Done'],
      assigneeUserId: [uuid(1), null],
      dueDate: [null, '2099-03-01'],
    };
    expect(describeActivity({ action: 'task.updated', changes })).toEqual([
      ['moved this from To do to Done'],
      ['took this from ', { person: uuid(1) }],
      ['set the due date to 1 Mar 2099'],
    ]);
  });
  it('is told in some way even if this page does not know it', () => {
    expect(describeActivity({ action: 'task.painted', changes: {} })[0]?.[0]).toContain('task.painted');
    expect(describeActivity({ action: 'task.updated', changes: { shape: [1, 2] } })).toEqual([
      ['changed the shape'],
    ]);
  });
});

describe('notifications', () => {
  const item = (more: Partial<Notification>): Notification => ({
    ...{
      id: uuid(1),
      type: 'task.assigned',
      at: '2030-01-01T00:00:00Z',
      readAt: null,
      project: null,
      task: null,
    },
    ...{ actor: null, commentId: null, fileId: null, status: null, dueDate: null, plan: null, endsAt: null },
    ...{ metric: null, conversationId: null },
    ...more,
  });
  it('have a sentence and a page for every type', () => {
    for (const type of notificationTypes) {
      const text = describeNotification(item({ type }));
      expect(text, type).not.toContain('does not know yet');
      expect(text, type).not.toMatch(/undefined|null/);
      expect(notificationPath(item({ type }), orgId)).toMatch(new RegExp(`^/orgs/${orgId}`));
    }
  });
  it('lead to what they are about', () => {
    const task = { id: uuid(7), key: 'WEB-7', title: 'Grid' };
    expect(describeNotification(item({ type: 'task.due_soon', task, dueDate: '2099-03-01' }))).toBe(
      'WEB-7 Grid is due on 1 Mar 2099',
    );
    expect(notificationPath(item({ task }), orgId)).toBe(`/orgs/${orgId}/tasks/${uuid(7)}`);
    expect(notificationPath(item({ type: 'usage.warned' }), orgId)).toBe(`/orgs/${orgId}/settings/billing`);
  });
});

describe('the audit log', () => {
  const entry = (more: Partial<AuditEntry>): AuditEntry => ({
    ...{ id: uuid(1), at: '2030-01-01T00:00:00Z', actor: null, actorType: 'user', ip: null, requestId: null },
    ...{ action: 'role.updated', targetType: 'role', targetId: uuid(2), metadata: {} },
    ...more,
  });
  it('shows a change of role as one step', () => {
    const metadata = { from: uuid(3), to: uuid(4) };
    expect(describeDetails(entry({ action: 'member.role_changed', targetType: 'member', metadata }))).toEqual(
      [
        { name: 'Member', kind: 'person', values: [uuid(2)] },
        { name: 'Role', kind: 'role', values: [uuid(3), uuid(4)] },
      ],
    );
  });
  it('shows settings before and after, and leaves out IDs without a name', () => {
    const metadata = { 'security.requireMfa': ['false', 'true'], invitationId: uuid(5), name: ['A', 'B'] };
    expect(
      describeDetails(entry({ action: 'organization.updated', targetType: 'organization', metadata })),
    ).toEqual([
      { name: 'Two-step sign-in required', kind: 'text', values: ['no', 'yes'] },
      { name: 'Name', kind: 'text', values: ['A', 'B'] },
    ]);
  });
  it('shows a list of permissions as a list', () => {
    const [detail] = describeDetails(entry({ metadata: { permissions: ['org.read', 'org.update'] } }));
    expect(detail?.values).toEqual(['org.read, org.update']);
  });
  it('has some words for an action it does not know', () => {
    expect(describeAction('galaxy.was_moved')).toBe('galaxy was moved');
  });
});

describe('plans', () => {
  const price = (interval: 'month' | 'year', amountMinor: number) => ({
    interval,
    amountMinor,
    currency: 'usd',
  });
  const limits = {
    ...{ seats: 5, projects: 1, storageBytes: null, apiRequestsPerMinute: 1, aiCreditsPerMonth: 2000 },
    auditRetentionDays: 1095,
  };
  const plan = (prices: Plan['prices']): Plan => ({ key: 'pro', name: 'Pro', limits, prices });
  it('promise no more than the price holds', () => {
    expect(yearlySaving(plan([price('month', 1200), price('year', 12000)]))).toBe(16);
    expect(yearlySaving(plan([price('month', 1000), price('year', 12000)]))).toBeNull();
    expect(yearlySaving(plan([price('year', 12000)]))).toBeNull();
  });
  it('say each limit in words', () => {
    expect(describeLimits(limits)).toEqual([
      '5 members',
      '1 project',
      'Unlimited storage',
      '2,000 AI credits a month',
      'Audit log for 3 years',
    ]);
  });
});

describe('mistakes in a form', () => {
  const messages = (schema: { safeParse: typeof registerSchema.safeParse }, value: unknown) =>
    schema.safeParse(value, { error: explain }).error?.issues.map(({ message }) => message);
  it('are explained in plain words', () => {
    expect(messages(registerSchema, { email: 'ann' })).toEqual([
      'Enter an email address such as ana@example.com',
    ]);
    expect(
      messages(completeRegistrationSchema as never, {
        token: 'x'.repeat(43),
        displayName: ' ',
        password: 'short',
      }),
    ).toEqual(['Fill this in', 'Use at least 12 characters']);
    expect(messages(updateProjectSchema as never, { dueDate: '1 May' })).toEqual(['Enter a date']);
  });
});
