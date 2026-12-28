import { newWorkspace, register } from './api.ts';
import { expect, message, test } from './test.ts';

/** A day near today, as the browser of the tests counts it. */
const day = (offset: number): string => {
  const date = new Date();
  date.setDate(date.getDate() + offset);
  return [date.getFullYear(), date.getMonth() + 1, date.getDate()]
    .map((part) => String(part).padStart(2, '0'))
    .join('-');
};

test('the summary counts the work, follows it live, and every number leads to its tasks', async ({
  open,
}) => {
  const [olivia, ann] = await Promise.all([register('Olivia Martins'), register('Ann Kowalski')]);
  const { path, projectId, addTask, statuses, call } = await newWorkspace(olivia, [ann]);
  const late = await addTask('Order the banners', {
    dueDate: day(-3),
    assigneeUserId: ann.id,
    priority: 'urgent',
  });
  await addTask('Write the copy', { dueDate: day(3), statusId: statuses['In progress'] });
  await addTask('Collect the logos', { statusId: statuses['Done'] });
  const page = await open(olivia);
  await page.goto(`${path}/projects/${projectId}/summary`);

  const glance = page.getByRole('list', { name: 'At a glance' });
  for (const fact of ['3 created', '1 finished', '1 due soon', '1 overdue']) {
    await expect(glance.getByRole('link', { name: fact })).toBeVisible();
  }
  await expect(
    page.getByRole('list', { name: 'Tasks by status' }).getByRole('link', { name: /^Done 1 33%/ }),
  ).toBeVisible();
  await expect(
    page
      .getByRole('list', { name: 'Open tasks per person' })
      .getByRole('link', { name: /Ann Kowalski 1 overdue 1/ }),
  ).toBeVisible();
  await expect(
    page.getByRole('img', { name: 'In the last 8 weeks, 3 tasks came in and 1 got finished.' }),
  ).toBeVisible();
  await page.getByRole('button', { name: 'Show as a table' }).click();
  await expect(page.getByRole('row').nth(1)).toHaveText(/31$/);

  // Someone finishes the late one while this page is open.
  await call('POST', `/tasks/${late['id']}/move`, { statusId: statuses['Done'], beforeTaskId: null });
  await expect(glance.getByRole('link', { name: '0 overdue' })).toBeVisible();
  await expect(glance.getByRole('link', { name: '2 finished' })).toBeVisible();
  await expect(page.getByRole('list', { name: 'Recent activity' }).getByRole('listitem').first()).toHaveText(
    /Olivia Martins moved this from Backlog to Done.*WEB-1Order the banners/,
  );

  await glance.getByRole('link', { name: '1 due soon' }).click();
  await expect(page.getByRole('list', { name: 'Tasks of Website' }).getByRole('listitem')).toHaveCount(1);
  await expect(page.getByRole('link', { name: 'Write the copy' })).toBeVisible();
});

test('the home page shows what is pressing first', async ({ open }) => {
  const olivia = await register('Olivia Martins');
  const { path, addTask } = await newWorkspace(olivia);
  const mine = { assigneeUserId: olivia.id };
  await addTask('Later', { ...mine, dueDate: day(20) });
  await addTask('Late', { ...mine, dueDate: day(-1) });
  await addTask('Now', { ...mine, dueDate: day(0) });
  await addTask('Without a date', mine);
  await addTask('Not mine', { dueDate: day(0) });
  const page = await open(olivia);
  await page.goto(path);
  const main = page.getByRole('main');
  await expect(main.getByRole('heading', { level: 3 })).toHaveText([/^Overdue/, /^Today/, /^Later/]);
  await expect(main.getByRole('list', { name: 'Your tasks: Today' }).getByRole('listitem')).toHaveCount(1);
  await expect(main.getByText('Not mine')).toHaveCount(0);
  await main.getByRole('link', { name: 'Late', exact: true }).click();
  await expect(
    page.getByRole('dialog', { name: 'Task' }).getByRole('textbox', { name: 'Title' }),
  ).toHaveValue('Late');
});

test('the bar at the top finds and creates tasks from every page', async ({ open }) => {
  const olivia = await register('Olivia Martins');
  const { path, call } = await newWorkspace(olivia);
  await call('POST', '/projects', { name: 'Mobile app', key: 'APP' });
  const page = await open(olivia);
  await page.goto(`${path}/members`);
  await expect(page.getByRole('heading', { name: 'Members', level: 1 })).toBeVisible();

  await page.getByRole('button', { name: 'Create a task' }).click();
  const dialog = page.getByRole('dialog', { name: 'New task' });
  await dialog.getByRole('combobox', { name: 'Project' }).click();
  await page.getByRole('option', { name: 'Mobile app' }).click();
  await dialog.getByRole('textbox', { name: 'Title' }).fill('Choose the app icon');
  await dialog.getByRole('button', { name: 'Create task' }).click();
  await expect(message(page, 'APP-1 is created')).toBeVisible();
  await expect(dialog).toBeHidden();

  // With the keyboard alone: into the field, down to the match, and open it.
  await page.keyboard.press('Control+k');
  await page.keyboard.type('icon');
  await expect(page.getByRole('option', { name: /Choose the app icon/ })).toBeVisible();
  await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue('Choose the app icon');

  // Enter without choosing one shows every match on a page.
  await page.keyboard.press('Control+k');
  await page.keyboard.type('app icon');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/tasks\?q=app(%20|\+)icon$/);
  await expect(page.getByRole('main').getByRole('link', { name: 'Choose the app icon' })).toBeVisible();
});

test('one click on a face filters the board, and a folded menu stays folded', async ({ open }) => {
  const [olivia, ann] = await Promise.all([register('Olivia Martins'), register('Ann Kowalski')]);
  const { board, addTask, statuses } = await newWorkspace(olivia, [ann]);
  await addTask('Hers', { assigneeUserId: ann.id, statusId: statuses['To do'] });
  await addTask('Nobodys', { statusId: statuses['To do'] });
  const page = await open(olivia);
  await page.goto(board);
  const cards = page.getByRole('region', { name: 'To do', exact: true }).getByRole('listitem');
  await expect(cards).toHaveCount(2);
  const face = page.getByRole('button', { name: 'Only tasks of Ann Kowalski' });
  await face.click();
  await expect(cards).toHaveCount(1);
  await expect(face).toHaveAttribute('aria-pressed', 'true');
  await face.click();
  await expect(cards).toHaveCount(2);

  const menu = page.getByRole('navigation', { name: 'Main' });
  await expect(menu).toBeVisible();
  await page.getByRole('button', { name: 'Hide the menu' }).click();
  await expect(menu).toBeHidden();
  await page.reload();
  await expect(cards).toHaveCount(2);
  await expect(menu).toBeHidden();
  await page.getByRole('button', { name: 'Show the menu' }).click();
  await expect(menu).toBeVisible();
});
