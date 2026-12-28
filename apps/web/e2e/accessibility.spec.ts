import type { BrowserContextOptions, Page } from '@playwright/test';

import { newWorkspace, register, type Person, type Workspace } from './api.ts';
import { expect, expectAccessible, test } from './test.ts';

const looks: Record<string, BrowserContextOptions> = {
  light: { colorScheme: 'light' },
  dark: { colorScheme: 'dark' },
  'on a phone': { viewport: { width: 360, height: 740 }, hasTouch: true, isMobile: true },
};

async function prepare(): Promise<Workspace & { olivia: Person; taskId: string; teamId: string }> {
  const [olivia, ann] = await Promise.all([register('Olivia Martins'), register('Ann Kowalski')]);
  const workspace = await newWorkspace(olivia, [ann]);
  const { call, addTask, projectId, statuses } = workspace;
  const label = await call('POST', '/labels', { name: 'Bug', color: '#d1242f' });
  const milestone = await call('POST', `/projects/${projectId}/milestones`, {
    name: 'Launch',
    dueDate: '2027-03-14',
  });
  const task = await addTask('Pictures load twice on slow connections', {
    statusId: statuses['In progress'],
    description:
      'See **below**:\n\n1. Open the page\n2. Wait\n\n| When | What |\n| --- | --- |\n| Now | Slow |',
    priority: 'urgent',
    dueDate: '2026-12-01',
    assigneeUserId: ann.id,
    labelIds: [label['id']],
    milestoneId: milestone['id'],
  });
  const blocker = await addTask('Order the banners', { statusId: statuses['To do'], priority: 'low' });
  await call('PUT', `/tasks/${task['id']}/blockers/${blocker['id']}`);
  await addTask('Compress them', { parentId: task['id'] });
  await call('POST', `/tasks/${task['id']}/comments`, { body: 'I see it too, `HTTP/2` or not.' });
  const team = await call('POST', '/teams', { name: 'Design' });
  await call('PUT', `/teams/${team['id']}/members/${ann.id}`, { isLead: true });
  return { ...workspace, olivia, taskId: task['id'] as string, teamId: team['id'] as string };
}

/** Opens a page, waits for all of it, and checks it. */
async function check(page: Page, path: string): Promise<void> {
  await page.goto(path);
  await expect(page.getByRole('heading', { level: 1 }).first()).toBeVisible();
  await expect(page.getByText('Loading', { exact: true })).toHaveCount(0);
  await expectAccessible(page);
  const [content, screen] = await page.evaluate(() => [
    document.documentElement.scrollWidth,
    window.innerWidth,
  ]);
  expect.soft(content, `width of ${path}`).toBeLessThanOrEqual(screen);
}

// Each has its own organization, because a Free plan allows 120 requests a minute, and people do not read this fast.
for (const [name, options] of Object.entries(looks)) {
  test.describe(name, () => {
    test('pages about work can be used by everyone', async ({ open }) => {
      test.slow();
      const { olivia, path, projectId, taskId } = await prepare();
      const page = await open(olivia, options);
      const project = `${path}/projects/${projectId}`;
      for (const at of [
        path,
        `${path}/tasks`,
        `${path}/projects`,
        `${project}/board`,
        `${project}/board?task=${taskId}`,
        `${project}/list`,
        `${project}/milestones`,
        `${project}/people`,
        `${project}/settings`,
        `${path}/tasks/${taskId}`,
      ]) {
        await check(page, at);
      }
    });

    test('pages about the organization can be used by everyone', async ({ open }) => {
      test.slow();
      const { olivia, path, teamId } = await prepare();
      const page = await open(olivia, options);
      for (const at of [
        `${path}/members`,
        `${path}/teams`,
        `${path}/teams/${teamId}`,
        `${path}/notifications`,
        `${path}/settings/general`,
        `${path}/settings/notifications`,
        `${path}/settings/security`,
        `${path}/settings/roles`,
        `${path}/settings/labels`,
        `${path}/settings/billing`,
        `${path}/settings/audit`,
      ]) {
        await check(page, at);
      }
    });

    test('pages around it, and dialogs, can be used by everyone', async ({ open }) => {
      test.slow();
      const { olivia, path, board } = await prepare();
      const stranger = await open(undefined, options);
      for (const at of [
        '/',
        '/pricing',
        '/login',
        '/register',
        '/password/forgot',
        '/invitations/accept',
        '/no/such/page',
      ]) {
        await check(stranger, at);
      }
      const page = await open(olivia, options);
      for (const at of ['/orgs', '/account/profile', '/account/security']) await check(page, at);
      for (const [at, button] of [
        [board, 'New task'],
        [`${path}/members`, 'Invite'],
        [`${path}/projects`, 'New project'],
        [`${path}/settings/roles`, 'New role'],
      ] as const) {
        await page.goto(at);
        await page.getByRole('button', { name: button }).first().click();
        await expect(page.getByRole('dialog')).toBeVisible();
        await expectAccessible(page);
      }
      await page.goto(board);
      await page.getByRole('combobox', { name: 'Assignee' }).click();
      await expect(page.getByRole('option', { name: 'Ann Kowalski' })).toBeVisible();
      await expectAccessible(page);
    });
  });
}
