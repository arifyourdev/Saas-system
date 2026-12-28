import { newWorkspace, register } from './api.ts';
import { expect, message, test } from './test.ts';

test('a task can be worked out in full, and keeps it', async ({ open }) => {
  const [olivia, ann] = await Promise.all([register('Olivia Martins'), register('Ann Kowalski')]);
  const { path, addTask, call } = await newWorkspace(olivia, [ann]);
  const [task] = await Promise.all([addTask('Copy'), addTask('Agree on the tone')]);
  const page = await open(olivia);
  await page.goto(`${path}/tasks/${task['id']}`);

  await page.getByRole('textbox', { name: 'Title' }).fill('Write the copy');
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Add a description' }).click();
  await page
    .getByRole('textbox', { name: 'Description' })
    .fill('Short and **friendly**.\n\n<img src=x onerror=alert(1)>');
  await page.keyboard.press('Control+Enter');
  await expect(page.getByRole('strong')).toHaveText('friendly');
  // HTML in Markdown is text, never part of the page.
  await expect(page.getByText('<img src=x onerror=alert(1)>')).toBeVisible();

  await page.getByRole('combobox', { name: 'Assignee' }).click();
  await page.getByRole('searchbox', { name: 'Search: Assignee' }).fill('kow');
  await page.getByRole('option', { name: 'Ann Kowalski' }).click();
  await page.getByRole('combobox', { name: 'Priority' }).click();
  await page.getByRole('option', { name: 'High' }).click();
  await page.getByLabel('Due').fill('2027-03-14');
  await page.keyboard.press('Enter');
  await page.getByRole('textbox', { name: 'Estimate' }).fill('a lot');
  await page.keyboard.press('Enter');
  await expect(message(page, /^Estimate: /)).toBeVisible();
  await page.getByRole('textbox', { name: 'Estimate' }).fill('2,5');
  await page.keyboard.press('Enter');

  await page.getByRole('button', { name: 'Add a subtask' }).click();
  await page.keyboard.type('Home page');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('link', { name: /Home page/ })).toBeVisible();
  await page.getByRole('combobox', { name: 'Add a task that must be done first' }).click();
  await page.getByRole('searchbox', { name: 'Search: Add a task that must be done first' }).fill('tone');
  await page.getByRole('option', { name: /Agree on the tone/ }).click();
  await expect(page.getByText('Waits for 1 other task')).toBeVisible();

  await page.reload();
  await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue('Write the copy');
  await expect(page.getByRole('combobox', { name: 'Assignee' })).toHaveText(/Ann Kowalski/);
  await expect(page.getByRole('combobox', { name: 'Priority' })).toHaveText('High');
  await expect(page.getByLabel('Due')).toHaveValue('2027-03-14');
  await expect(page.getByRole('textbox', { name: 'Estimate' })).toHaveValue('2.5');
  await page.getByRole('tab', { name: 'Activity' }).click();
  await expect(page.getByText(/Olivia Martins/).first()).toBeVisible();
  const saved = await call('GET', `/tasks/${task['id']}`);
  expect(saved).toMatchObject({ estimate: 2.5, priority: 'high', assignee: { userId: ann.id } });
});

test('what others write cannot run anything in this page', async ({ open }) => {
  const script = '<img src=x onerror=alert(1)>';
  const [olivia, mallory] = await Promise.all([register('Olivia Martins'), register(`Mal ${script} Lory`)]);
  const { path, addTask, call } = await newWorkspace(olivia, [mallory]);
  const task = await addTask(`Title ${script}`, {
    description: `[A link](javascript:alert(1)) [Another](data:text/html,${encodeURIComponent(script)})`,
    assigneeUserId: mallory.id,
  });
  await call('POST', `/tasks/${task['id']}/comments`, {
    body: `<script>alert(1)</script>\n\n![A picture](https://tracker.invalid/seen.png) <javascript:alert(1)>`,
  });
  const page = await open(olivia);
  const asked: string[] = [];
  page.on('request', (request) => asked.push(request.url()));
  page.on('dialog', (dialog) => {
    asked.push(`dialog: ${dialog.message()}`);
    void dialog.dismiss();
  });
  await page.goto(`${path}/tasks/${task['id']}`);
  await expect(page.getByText('<script>alert(1)</script>')).toBeVisible();
  await page.getByText('A link', { exact: true }).click();
  await expect(page.getByText(`Mal ${script} Lory`).first()).toBeVisible();
  const hrefs = await page
    .locator('a')
    .evaluateAll((links) => links.map((link) => link.getAttribute('href')));
  expect(hrefs.filter((href) => /^\s*(javascript|data):/i.test(href ?? ''))).toEqual([]);
  expect(asked.filter((url) => url.startsWith('dialog') || url.includes('tracker'))).toEqual([]);
  expect(await page.locator('img[src="x"]').count()).toBe(0);
});

test('naming someone in a comment tells them at once', async ({ open }) => {
  const [olivia, ann] = await Promise.all([register('Olivia Martins'), register('Ann Kowalski')]);
  const { path, addTask } = await newWorkspace(olivia, [ann]);
  const task = await addTask('Write the copy');
  const [hers, theirs] = await Promise.all([open(olivia), open(ann)]);
  await Promise.all([hers.goto(`${path}/tasks/${task['id']}`), theirs.goto(path)]);
  await expect(theirs.getByRole('link', { name: /^Notifications/ })).toBeVisible();
  const before = await theirs.getByRole('link', { name: /^Notifications/ }).getAttribute('aria-label');

  await hers.getByLabel('New comment').click();
  await hers.keyboard.type('Could you read this, @kow');
  await expect(hers.getByRole('option', { name: 'Ann Kowalski' })).toBeVisible();
  await hers.keyboard.press('Enter');
  await hers.keyboard.type('?');
  await hers.getByRole('button', { name: 'Comment' }).click();
  await expect(hers.getByText('Could you read this, @Ann Kowalski ?')).toBeVisible();
  await expect(hers.getByLabel('New comment')).toHaveValue('');

  await expect(theirs.getByRole('link', { name: /^Notifications/ })).not.toHaveAccessibleName(before ?? '');
  await theirs.getByRole('link', { name: /^Notifications/ }).click();
  await theirs.getByRole('link', { name: 'Olivia Martins mentioned you in WEB-1 Write the copy' }).click();
  await expect(theirs.getByText('Could you read this, @Ann Kowalski ?')).toBeVisible();
});

test('a file goes through the virus check and comes back as it was', async ({ open }) => {
  const olivia = await register('Olivia Martins');
  const { path, addTask } = await newWorkspace(olivia);
  const task = await addTask('Collect the logos');
  const page = await open(olivia);
  await page.goto(`${path}/tasks/${task['id']}`);
  const choosing = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Add files' }).click();
  const text = `Harbour Works, ${olivia.id}\n`;
  await (
    await choosing
  ).setFiles([
    { name: 'names & places.txt', mimeType: 'text/plain', buffer: Buffer.from(text) },
    { name: 'empty.txt', mimeType: 'text/plain', buffer: Buffer.alloc(0) },
  ]);
  await expect(message(page, 'empty.txt: The file is empty')).toBeVisible();
  // Appears by itself, once the worker has looked at the file.
  const button = page.getByRole('button', { name: 'Download names & places.txt' });
  await expect(button).toBeVisible({ timeout: 30_000 });
  const downloading = page.waitForEvent('download');
  await button.click();
  const download = await downloading;
  expect(download.suggestedFilename()).toBe('names & places.txt');
  const parts: Buffer[] = [];
  for await (const part of await download.createReadStream()) parts.push(part as Buffer);
  expect(Buffer.concat(parts).toString()).toBe(text);
});

test('a change to something that was changed meanwhile is not lost in silence', async ({ open }) => {
  const olivia = await register('Olivia Martins');
  const { path, addTask, call } = await newWorkspace(olivia);
  const task = await addTask('First title');
  const page = await open(olivia);
  await page.goto(`${path}/tasks/${task['id']}`);
  await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue('First title');
  // Someone else is faster, by the moment that this request is on its way.
  await page.route(`**/tasks/${task['id']}`, async (route) => {
    if (route.request().method() === 'PATCH') {
      await call('PATCH', `/tasks/${task['id']}`, { title: 'Their title' }, task['version'] as number);
    }
    await route.continue();
  });
  await page.getByRole('textbox', { name: 'Title' }).fill('My title');
  await page.keyboard.press('Enter');
  await expect(message(page, /^Someone else changed this in the meantime/)).toBeVisible();
  await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue('Their title');
});

test('a deleted task leaves the board, and its address says that it is gone', async ({ open }) => {
  const olivia = await register('Olivia Martins');
  const { board, path, addTask } = await newWorkspace(olivia);
  const task = await addTask('Not needed');
  const page = await open(olivia);
  await page.goto(`${board}?task=${task['id']}`);
  const panel = page.getByRole('dialog', { name: 'Task' });
  await panel.getByRole('button', { name: 'More actions' }).click();
  await page.getByRole('menuitem', { name: 'Delete task' }).click();
  await page.getByRole('button', { name: 'Delete task' }).click();
  await expect(panel).toBeHidden();
  await expect(page.getByRole('link', { name: 'Not needed' })).toHaveCount(0);
  await page.goto(`${path}/tasks/${task['id']}`);
  await expect(page.getByText('This does not exist, or you do not have access to it.')).toBeVisible();
});
