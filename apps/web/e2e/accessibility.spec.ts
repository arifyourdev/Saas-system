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

// Each has its own organization, because a plan limits the requests of a minute, and people do not read this fast.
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
        `${project}/summary`,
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
        `${path}/settings/assistant`,
        `${path}/settings/billing`,
        `${path}/settings/audit`,
      ]) {
        await check(page, at);
      }
    });

    test('pages of the assistant can be used by everyone', async ({ open }) => {
      test.slow();
      const { olivia, path, projectId, call } = await prepare();
      await call('POST', '/ai/preferences', { content: 'We release on Tuesdays' });
      const run = { feature: 'chat', projectId, text: 'What is overdue, and why do pictures load twice?' };
      const answered = await call('POST', '/ai/runs', run);
      const conversation = async (id: string, status: string) => {
        const runs = async () => (await call('GET', `/ai/conversations/${id}`))['runs'] as unknown;
        await expect.poll(runs, { timeout: 20_000 }).toMatchObject([{ status }]);
        return `${path}/assistant/${id}`;
      };
      const answer = await conversation(answered['conversationId'], 'succeeded');
      const reported = await call('POST', '/ai/runs', { feature: 'progress_report', projectId });
      const report = await conversation(reported['conversationId'], 'succeeded');
      const text = 'Compress the pictures. Load them later.';
      const planned = await call('POST', '/ai/runs', { feature: 'planning', projectId, text });
      const plan = await conversation(planned['conversationId'], 'awaiting_approval');

      const page = await open(olivia, options);
      for (const at of [`${path}/assistant`, answer, report, plan]) await check(page, at);
      await page.getByRole('button', { name: 'Edit Load them later' }).click();
      await expect(page.getByRole('textbox', { name: 'Title' })).toBeVisible();
      await expectAccessible(page);
      await page.getByRole('button', { name: /^Add 2 milestones/ }).click();
      await expect(page.getByText('Accepted')).toBeVisible();
      await expectAccessible(page);
      await page.goto(`${path}/assistant`);
      await page.getByRole('button', { name: /^Summarize a meeting/ }).click();
      await expect(page.getByRole('dialog')).toBeVisible();
      await expectAccessible(page);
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
        [board, 'Create a task'],
        [`${path}/members`, 'Invite'],
        [`${path}/projects`, 'New project'],
        [`${path}/settings/roles`, 'New role'],
      ] as const) {
        await page.goto(at);
        await page.getByRole('button', { name: button }).first().click();
        await expect(page.getByRole('dialog')).toBeVisible();
        await expectAccessible(page);
      }
      await page.getByRole('dialog').press('Escape');
      await page.getByRole('combobox', { name: 'Search tasks' }).fill('pictures');
      await expect(page.getByRole('option', { name: /Pictures load twice/ })).toBeVisible();
      await expectAccessible(page, '[role="search"]');
      await expectAccessible(page, '[role="presentation"]:has([role="listbox"])');
      // While matches show, a screen reader hears only the field and the list. The rest comes back with the next Tab.
      await expect(page.getByRole('main')).toHaveCount(0);
      await page.keyboard.press('Tab');
      await expect(page.getByRole('listbox')).toHaveCount(0);
      await expect(page.getByRole('main')).toHaveCount(1);
      await expectAccessible(page);
      await page.goto(board);
      const filter = page.getByRole('combobox', { name: 'Assignee' });
      // With a finger, as on a phone. A mouse that Playwright imitates there lacks an event in Firefox.
      await (options.hasTouch ? filter.tap() : filter.click());
      await expect(page.getByRole('option', { name: 'Ann Kowalski' })).toBeVisible();
      await expectAccessible(page);
    });
  });
}
