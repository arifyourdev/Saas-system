import type { Page } from '@playwright/test';

import { newWorkspace, register, type Workspace } from './api.ts';
import { expect, message, test } from './test.ts';

/**
 * The real core, worker and AI service. Only the model is replaced, by fixed rules (apps/ai/tests/demo.py), so that
 * every answer is known and none costs anything.
 */
const waitForAnswer = { timeout: 20_000 };
const suggestions = (page: Page) => page.getByRole('region', { name: 'Suggested changes' });

test('a question is answered with a source, and the conversation goes on', async ({ open }) => {
  const ada = await register('Ada Moreno');
  const { path, addTask } = await newWorkspace(ada);
  await addTask('Refund rules', { description: 'Refunds take five days.' });
  const page = await open(ada);
  await page.goto(path);
  await page.getByRole('link', { name: 'Assistant', exact: true }).click();
  const question = page.getByRole('textbox', { name: 'Ask the assistant' });
  await question.fill('How long do refunds take?');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { level: 1, name: 'How long do refunds take?' })).toBeVisible();
  await expect(page.getByText('“Refunds take five days.”').first()).toBeVisible(waitForAnswer);

  const source = page.getByRole('link', { name: 'Source 1: WEB-1 Refund rules' });
  await expect(page.getByRole('region', { name: 'Sources' }).getByRole('listitem')).toHaveCount(1);
  await page.getByRole('textbox', { name: 'Ask something else' }).fill('What is overdue?');
  await page.getByRole('button', { name: 'Ask', exact: true }).click();
  await expect(page.getByText('I found nothing about it.')).toBeVisible(waitForAnswer);

  await source.click();
  await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue('Refund rules');
  await page.goBack();
  await page.getByRole('button', { name: 'Delete conversation' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Delete conversation' }).click();
  await expect(message(page, 'The conversation is deleted')).toBeVisible();
  await expect(page.getByText('Only you can see what you ask here.')).toBeVisible();
});

test('a plan is changed, accepted in part, and becomes tasks', async ({ open }) => {
  const [ada, ben] = await Promise.all([register('Ada Moreno'), register('Ben Okafor')]);
  const { board, call, projectId, path } = await newWorkspace(ada, [ben]);
  const page = await open(ada);
  await page.goto(board);
  await page.getByRole('main').getByRole('button', { name: 'Assistant' }).click();
  await page.getByRole('menuitem', { name: 'Plan a project' }).click();
  const goal = page.getByRole('textbox', { name: 'What do you want to reach?' });
  await page.getByRole('button', { name: 'Suggest a plan' }).click();
  await expect(goal).toHaveAccessibleDescription(/.+/);
  await goal.fill('Book the hall. Print the flyers. Sell tickets.');
  await page.getByRole('button', { name: 'Suggest a plan' }).click();

  const review = suggestions(page);
  await expect(review.getByRole('button', { name: 'Add 2 milestones and 5 tasks' })).toBeEnabled(
    waitForAnswer,
  );
  await expect(page.getByText('Accept or reject the suggestions first.')).toBeVisible();
  // Nothing exists until someone accepts it.
  expect((await call('GET', `/tasks?projectId=${projectId}`))['data']).toEqual([]);

  await review.getByRole('checkbox', { name: 'Sell tickets' }).click();
  await review.getByRole('button', { name: 'Edit Book the hall' }).click();
  await review.getByRole('textbox', { name: 'Title' }).fill('Book the town hall');
  await review.getByRole('combobox', { name: 'Assignee' }).click();
  await page.getByRole('option', { name: 'Ben Okafor' }).click();
  await review.getByRole('button', { name: 'Done' }).click();
  await expect(review.getByRole('img', { name: 'Ben Okafor' })).toBeVisible();
  await review.getByRole('button', { name: 'Add 2 milestones and 4 tasks' }).click();
  await expect(review.getByText('Accepted')).toBeVisible();
  await review.getByRole('link', { name: /WEB-1 Book the town hall/ }).click();
  await expect(page.getByRole('textbox', { name: 'Title' })).toHaveValue('Book the town hall');
  await expect(page.getByRole('combobox', { name: 'Assignee' })).toHaveText(/Ben Okafor/);
  await expect(page.getByRole('combobox', { name: 'Milestone' })).toHaveText(/First version/);
  await page.goto(`${path}/projects/${projectId}/milestones`);
  await expect(page.getByText('First version')).toBeVisible();
});

test('a suggestion about a task that changed since is not made', async ({ open }) => {
  const ada = await register('Ada Moreno');
  const { board, call, addTask } = await newWorkspace(ada);
  const [checkout, banners] = [
    await addTask('Fix the checkout', { dueDate: '2026-12-01' }),
    await addTask('Order the banners', { dueDate: '2026-12-02' }),
  ];
  const page = await open(ada);
  await page.goto(board);
  await page.getByRole('main').getByRole('button', { name: 'Assistant' }).click();
  await page.getByRole('menuitem', { name: 'Set priorities' }).click();
  const review = suggestions(page);
  await expect(review.getByText('Priority: No priority → Urgent')).toHaveCount(2, waitForAnswer);

  await call('PATCH', `/tasks/${checkout['id']}`, { title: 'Fix the checkout now' }, checkout['version']);
  await review.getByRole('button', { name: 'Change 2 tasks' }).click();
  // Once it is known here as well, that task is no longer chosen. The message still means the right one.
  await expect(review.getByRole('link', { name: 'Someone changed this task' })).toBeVisible();
  await expect(review.getByRole('alert')).toContainText(
    'Nothing was changed. WEB-1: Someone changed this task',
  );
  await review.getByRole('button', { name: 'Change 1 task' }).click();
  await expect(review.getByText('Accepted')).toBeVisible();
  const [one, two] = await Promise.all([checkout, banners].map(({ id }) => call('GET', `/tasks/${id}`)));
  expect([one?.['priority'], two?.['priority']]).toEqual(['none', 'urgent']);
});

test('a recording becomes a summary, and the summary becomes tasks', async ({ open }) => {
  const ada = await register('Ada Moreno');
  const { path } = await newWorkspace(ada);
  const page = await open(ada);
  await page.goto(`${path}/assistant`);
  await page.getByRole('button', { name: /^Summarize a meeting/ }).click();
  const chooser = page.waitForEvent('filechooser');
  await page.getByRole('button', { name: 'Choose a text or subtitle file' }).click();
  await (
    await chooser
  ).setFiles({
    name: 'weekly.vtt',
    mimeType: 'text/vtt',
    buffer: Buffer.from(
      'WEBVTT\n\n00:01.000 --> 00:03.000\n<v Ann>We agreed to launch in May</v>\n\n00:04.000 --> 00:06.000\n<v Ben>Ann will call the printer by Friday</v>\n',
    ),
  });
  await expect(page.getByRole('textbox', { name: 'Notes or transcript' })).toHaveValue(
    'Ann: We agreed to launch in May\nBen: Ann will call the printer by Friday',
  );
  await page.getByRole('button', { name: 'Summarize', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Decisions' })).toBeVisible(waitForAnswer);
  await expect(page.getByText('Call the printer (Ann, due Friday)')).toBeVisible();

  await page.getByRole('button', { name: 'Make tasks from this' }).click();
  await page.getByRole('combobox', { name: 'Project' }).click();
  await page.getByRole('option', { name: 'Website' }).click();
  await page.getByRole('button', { name: 'Suggest tasks' }).click();
  await suggestions(page).getByRole('button', { name: 'Reject all' }).click(waitForAnswer);
  await expect(page.getByText('You rejected these suggestions. Nothing was changed.')).toBeVisible();
});

test('an answer can be watched and stopped', async ({ open }) => {
  const ada = await register('Ada Moreno');
  const { path } = await newWorkspace(ada);
  const page = await open(ada);
  await page.goto(`${path}/assistant`);
  await page
    .getByRole('textbox', { name: 'Ask the assistant' })
    .fill('Tell me everything, and take your time');
  await page.keyboard.press('Enter');
  await expect(page.getByText('This goes on and on.').first()).toBeVisible(waitForAnswer);
  await page.getByRole('button', { name: 'Stop' }).click();
  await expect(page.getByText('This was stopped.')).toBeVisible(waitForAnswer);
  await expect(page.getByRole('textbox', { name: 'Ask something else' })).toBeVisible();
});

test('the assistant follows its settings', async ({ open }) => {
  const [ada, ben] = await Promise.all([register('Ada Moreno'), register('Ben Okafor')]);
  const { path }: Workspace = await newWorkspace(ada, [ben]);
  const page = await open(ada);
  await page.goto(`${path}/settings/assistant`);
  await page.getByRole('button', { name: 'New note' }).click();
  await page.getByRole('textbox', { name: 'Note' }).fill('Write in Spanish');
  await page.getByRole('button', { name: 'Add note' }).click();
  await expect(page.getByRole('list', { name: 'Notes for the assistant' })).toContainText('Write in Spanish');
  await page.getByRole('textbox', { name: /^AI credits for each person/ }).fill('1');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(message(page, 'Saved')).toBeVisible();

  const other = await open(ben);
  await other.goto(`${path}/assistant`);
  await other.getByRole('textbox', { name: 'Ask the assistant' }).fill('What is overdue?');
  await other.keyboard.press('Enter');
  await expect(message(other, 'You used the 1 AI credits that each person has a month')).toBeVisible();
  // What was typed is not lost.
  await expect(other.getByRole('textbox', { name: 'Ask the assistant' })).toHaveValue('What is overdue?');

  await page.getByRole('switch', { name: 'Members can use the assistant' }).click();
  await expect(page.getByRole('link', { name: 'Assistant', exact: true })).toHaveCount(1);
  await expect(other.getByText('The assistant is turned off in this organization.')).toBeVisible();
  await other.goto(`${path}/settings/assistant`);
  await expect(other.getByText('You do not have access to this.').first()).toBeVisible();
});
