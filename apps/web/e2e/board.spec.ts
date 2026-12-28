import type { Locator, Page } from '@playwright/test';

import { newWorkspace, register } from './api.ts';
import { expect, test } from './test.ts';

const column = (page: Page, name: string): Locator => page.getByRole('region', { name, exact: true });
/** The titles in a column, from top to bottom. */
const titles = (page: Page, name: string): Locator =>
  column(page, name).getByRole('listitem').getByRole('link');

/** Carries a card below another one, which makes room above itself when the card arrives. */
async function dragBelow(page: Page, from: Locator, to: Locator): Promise<void> {
  const [start, end] = [await from.boundingBox(), await to.boundingBox()];
  if (!start || !end) throw new Error('Nothing to drag');
  await page.mouse.move(start.x + 40, start.y + 6);
  await page.mouse.down();
  await page.mouse.move(start.x + 60, start.y + 20, { steps: 4 });
  await page.mouse.move(end.x + 60, end.y + 20, { steps: 12 });
  await page.mouse.move(end.x + 60, end.y + end.height * 1.5, { steps: 12 });
  await page.mouse.up();
}

test('a card moves with the mouse, with the keyboard and with the menu', async ({ open }) => {
  const olivia = await register('Olivia Martins');
  const { board, addTask, statuses, call } = await newWorkspace(olivia);
  await addTask('Copy', { statusId: statuses['To do'] });
  await addTask('Pictures', { statusId: statuses['To do'] });
  const doing = await addTask('Layout', { statusId: statuses['In progress'] });
  const page = await open(olivia);
  await page.goto(board);
  await expect(titles(page, 'To do')).toHaveText(['Copy', 'Pictures']);

  const saved = page.waitForResponse((response) => response.url().endsWith('/move'));
  await dragBelow(
    page,
    column(page, 'To do').getByRole('listitem').first(),
    column(page, 'In progress').getByRole('listitem').first(),
  );
  await expect(titles(page, 'In progress')).toHaveText(['Layout', 'Copy']);
  expect((await saved).status()).toBe(200);
  await page.reload();
  await expect(titles(page, 'In progress')).toHaveText(['Layout', 'Copy']);
  await expect(titles(page, 'To do')).toHaveText(['Pictures']);

  // Space picks it up, the arrows carry it, and a screen reader hears where it is.
  await titles(page, 'In progress').first().focus();
  await page.keyboard.press('Space');
  await expect(page.getByText(/^Picked up WEB-3\.$|WEB-3 is in In progress/)).toBeAttached();
  await page.keyboard.press('ArrowDown');
  await expect(page.getByText('WEB-3 is in In progress, place 2 of 2.')).toBeAttached();
  const again = page.waitForResponse((response) => response.url().endsWith('/move'));
  await page.keyboard.press('Space');
  await expect(titles(page, 'In progress')).toHaveText(['Copy', 'Layout']);
  expect((await again).status()).toBe(200);
  // Not opened by the key that dropped it.
  await expect(page.getByRole('dialog')).toBeHidden();

  await column(page, 'To do').getByRole('listitem').first().hover();
  await page.getByRole('button', { name: 'Move WEB-2' }).click();
  await page.getByRole('menuitem', { name: 'Done' }).click();
  await expect(titles(page, 'Done')).toHaveText(['Pictures']);
  await expect(async () => {
    const task = await call('GET', `/tasks/${doing['id']}`);
    expect(task['status'].name).toBe('In progress');
  }).toPass();
});

test('filters are part of the address, and so is the open task', async ({ open }) => {
  const olivia = await register('Olivia Martins');
  const { board, addTask, statuses } = await newWorkspace(olivia);
  await addTask('Broken form', { priority: 'urgent', statusId: statuses['To do'] });
  await addTask('Nicer icons', { priority: 'low', statusId: statuses['To do'] });
  const page = await open(olivia);
  await page.goto(board);
  await page.getByRole('combobox', { name: 'Priority' }).click();
  await page.getByRole('option', { name: 'Urgent' }).click();
  await expect(titles(page, 'To do')).toHaveText(['Broken form']);
  await expect(page).toHaveURL(/priority=urgent/);
  await titles(page, 'To do').first().click();
  await expect(
    page.getByRole('dialog', { name: 'Task' }).getByRole('textbox', { name: 'Title' }),
  ).toHaveValue('Broken form');

  // The same address shows the same to a colleague, or after coming back.
  await page.reload();
  await expect(
    page.getByRole('dialog', { name: 'Task' }).getByRole('textbox', { name: 'Title' }),
  ).toHaveValue('Broken form');
  await expect(titles(page, 'To do')).toHaveText(['Broken form']);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toBeHidden();
  await page.getByRole('button', { name: 'Clear' }).click();
  await expect(titles(page, 'To do')).toHaveText(['Broken form', 'Nicer icons']);
  await expect(page).toHaveURL(board);
});

test('what one person does shows for the other without reloading', async ({ open }) => {
  const [olivia, ann] = await Promise.all([register('Olivia Martins'), register('Ann Kowalski')]);
  const { board } = await newWorkspace(olivia, [ann]);
  const [hers, theirs] = await Promise.all([open(olivia), open(ann)]);
  await Promise.all([hers.goto(board), theirs.goto(board)]);
  // Each sees that the other is here, which also says that both are connected.
  await expect(
    hers.getByRole('list', { name: 'Also here now' }).getByRole('img', { name: 'Ann Kowalski' }),
  ).toBeAttached();
  await expect(
    theirs.getByRole('list', { name: 'Also here now' }).getByRole('img', { name: 'Olivia Martins' }),
  ).toBeVisible();

  await column(hers, 'To do').getByRole('button', { name: 'Add a task' }).click();
  await hers.keyboard.type('Order the banners');
  await hers.keyboard.press('Enter');
  await expect(titles(theirs, 'To do')).toHaveText(['Order the banners']);
  await column(theirs, 'To do').getByRole('listitem').first().hover();
  await theirs.getByRole('button', { name: 'Move WEB-1' }).click();
  await theirs.getByRole('menuitem', { name: 'Done' }).click();
  await expect(titles(hers, 'Done')).toHaveText(['Order the banners']);

  await theirs.close();
  await expect(hers.getByRole('list', { name: 'Also here now' })).toBeHidden({ timeout: 20_000 });
});

test('who may only read gets no buttons to change things', async ({ open }) => {
  const [olivia, vera] = await Promise.all([register('Olivia Martins'), register('Vera Lind')]);
  const { board, addTask, call, projectId, statuses } = await newWorkspace(olivia, [vera]);
  const task = await addTask('Copy', { statusId: statuses['To do'] });
  const roles = (await call('GET', '/roles'))['data'] as { id: string; name: string; scope: string }[];
  const viewer = (scope: string) => roles.find((role) => role.scope === scope && role.name === 'Viewer')?.id;
  await call('PUT', `/projects/${projectId}/members/${vera.id}`, { roleId: viewer('project') });
  const { version } = await call('GET', `/members/${vera.id}`);
  await call('PUT', `/members/${vera.id}/role`, { roleId: viewer('org') }, version as number);

  const page = await open(vera);
  await page.goto(`${board}?task=${task['id']}`);
  const panel = page.getByRole('dialog', { name: 'Task' });
  await expect(panel.getByRole('heading', { name: 'Copy' })).toBeVisible();
  await expect(panel.getByRole('textbox', { name: 'Title' })).toBeHidden();
  await expect(panel.getByRole('combobox', { name: 'Status' })).toBeDisabled();
  await expect(panel.getByRole('button', { name: /Add|Edit|Comment/ })).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(column(page, 'To do').getByRole('listitem')).toHaveCount(1);
  await expect(page.getByRole('button', { name: /New task|Add a task|Move WEB/ })).toHaveCount(0);
});
