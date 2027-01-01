import type { Request } from '@playwright/test';

import { newWorkspace, register } from './api.ts';
import { urls } from './stack.ts';
import { expect, test } from './test.ts';

// Counts bytes and requests, which are the same on every computer. How long that takes is in docs/performance/README.md.
test('opening a board for the first time stays cheap', async ({ open }) => {
  const olivia = await register('Olivia Martins');
  const { board, addTask } = await newWorkspace(olivia);
  await addTask('First');
  const page = await open(olivia);
  const finished: Request[] = [];
  page.on('requestfinished', (request) => finished.push(request));
  await page.goto(board);
  await expect(page.getByRole('link', { name: 'First' })).toBeVisible();

  const scripts = finished.filter((request) => request.resourceType() === 'script');
  const sizes = await Promise.all(scripts.map((request) => request.sizes()));
  const kilobytes = sizes.reduce((sum, { responseBodySize }) => sum + responseBodySize, 0) / 1000;
  const questions = finished.map((request) => request.url()).filter((url) => url.startsWith(`${urls.api}/`));
  // 400 when this was written. Most of it is React, Next.js and the parts of dialogs and menus.
  expect.soft(kilobytes, 'kB of scripts, compressed').toBeGreaterThan(100);
  expect.soft(kilobytes, 'kB of scripts, compressed').toBeLessThan(440);
  expect.soft(questions.length, 'requests to the API').toBeLessThanOrEqual(15);
});

test('a page asks for nothing twice', async ({ open }) => {
  const olivia = await register('Olivia Martins');
  const { board, addTask } = await newWorkspace(olivia);
  await addTask('First');
  const page = await open(olivia);
  const asked: string[] = [];
  page.on('request', (request) => {
    if (request.url().startsWith(`${urls.api}/`) && request.method() !== 'OPTIONS') asked.push(request.url());
  });
  // Whether React begins a page again depends on what arrives first. That was how one view in three asked twice.
  for (let view = 1; view <= 8; view++) {
    asked.length = 0;
    await page.goto(board);
    await expect(page.getByRole('link', { name: 'First' })).toBeVisible();
    const again = asked.filter((url, at) => asked.indexOf(url) !== at);
    expect(again, `sent twice in view ${view}`).toEqual([]);
  }
});

test('a page asks for its board without waiting for its organization', async ({ open }) => {
  const olivia = await register('Olivia Martins');
  const { orgId, board, addTask } = await newWorkspace(olivia);
  await addTask('First');
  const page = await open(olivia);
  const askedForBoard = page.waitForRequest(
    (request) => request.url().startsWith(`${urls.api}/`) && request.url().includes('/board?'),
  );
  // If the board waited for this answer, both would wait for ever.
  await page.route(`${urls.api}/v1/orgs/${orgId}`, async (route) => {
    await askedForBoard;
    await route.continue();
  });
  await page.goto(board);
  await expect(page.getByRole('link', { name: 'First' })).toBeVisible();
});
