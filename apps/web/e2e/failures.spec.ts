import type { WebSocketRoute } from '@playwright/test';

import { newWorkspace, register } from './api.ts';
import { expect, message, test } from './test.ts';

test('a lost connection is said, keeps what was written, and catches up afterwards', async ({ open }) => {
  const olivia = await register('Olivia Martins');
  const { board, addTask, statuses } = await newWorkspace(olivia);
  const task = await addTask('First', { statusId: statuses['To do'] });
  const page = await open(olivia);
  let down = false;
  const sockets: WebSocketRoute[] = [];
  await page.routeWebSocket(/\/realtime/, (socket) => {
    // Without a network, an attempt gets no answer at all.
    if (down) return;
    socket.connectToServer();
    sockets.push(socket);
  });
  await page.goto(`${board}?task=${task['id']}`);
  await expect(page.getByLabel('New comment')).toBeVisible();
  await expect.poll(() => sockets.length).toBeGreaterThan(0);

  down = true;
  await page.context().setOffline(true);
  for (const socket of sockets) await socket.close();
  await page.getByLabel('New comment').fill('Written on the train');
  await page.getByRole('button', { name: 'Comment' }).click();
  await expect(message(page, /^No answer from the server/)).toBeVisible();
  await expect(page.getByLabel('New comment')).toHaveValue('Written on the train');
  await expect(page.getByText('Live updates are paused. Reconnecting…')).toBeVisible({ timeout: 12_000 });
  await addTask('Second', { statusId: statuses['To do'] });

  down = false;
  await page.context().setOffline(false);
  await expect(page.getByRole('link', { name: 'Second' })).toBeVisible({ timeout: 5_000 });
  await expect(page.getByText('Live updates are paused')).toBeHidden();
  // Also survives closing the tab by mistake.
  await page.reload();
  await expect(page.getByLabel('New comment')).toHaveValue('Written on the train');
  await page.getByRole('button', { name: 'Comment' }).click();
  await expect(page.getByLabel('New comment')).toHaveValue('');
});

test('where WebSockets are blocked, a page still follows what others do', async ({ open }) => {
  const olivia = await register('Olivia Martins');
  const { board, addTask } = await newWorkspace(olivia);
  await addTask('First');
  const page = await open(olivia);
  await page.clock.install();
  await page.routeWebSocket(/\/realtime/, (socket) => socket.close());
  await page.goto(board);
  await expect(page.getByRole('link', { name: 'First' })).toBeVisible();
  await addTask('Second');
  await page.clock.fastForward(20_000);
  await expect(page.getByText('Live updates are paused. Reconnecting…')).toBeVisible();
  await expect(page.getByRole('link', { name: 'Second' })).toBeHidden();
  await page.clock.fastForward(75_000);
  await expect(page.getByRole('link', { name: 'Second' })).toBeVisible();
});

test('an answer that got lost does not create a task twice', async ({ open }) => {
  const olivia = await register('Olivia Martins');
  const { board, call, projectId } = await newWorkspace(olivia);
  const page = await open(olivia);
  await page.goto(board);
  let lost = 0;
  await page.route(
    `**/projects/${projectId}/tasks`,
    async (route) => {
      // The server does its work, and the browser never hears about it.
      await route.fetch();
      lost++;
      await route.abort('connectionreset');
    },
    { times: 1 },
  );
  await page.getByRole('region', { name: 'To do' }).getByRole('button', { name: 'Add a task' }).click();
  await page.keyboard.type('Only once');
  await page.keyboard.press('Enter');
  await expect(page.getByLabel('Add a task: title')).toHaveValue('');
  expect(lost).toBe(1);
  await expect(page.getByRole('link', { name: 'Only once' })).toHaveCount(1);
  expect((await call('GET', '/tasks'))['data']).toHaveLength(1);
});

test('a server in trouble leaves the page usable, and trying again helps', async ({ open }) => {
  const olivia = await register('Olivia Martins');
  const { path } = await newWorkspace(olivia);
  const page = await open(olivia);
  let broken = true;
  await page.route('**/members?**', (route) => (broken ? route.fulfill({ status: 503 }) : route.continue()));
  await page.goto(`${path}/members`);
  await expect(page.getByRole('alert').getByText('No answer from the server.')).toBeVisible({
    timeout: 20_000,
  });
  await expect(page.getByRole('link', { name: 'Projects', exact: true })).toBeVisible();
  broken = false;
  await page.getByRole('button', { name: 'Try again' }).click();
  await expect(page.getByRole('row', { name: /Olivia Martins/ })).toBeVisible();
});
