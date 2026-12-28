import { linkInEmail, newEmail, register } from './api.ts';
import { expect, expectAccessible, test } from './test.ts';

test('from the first page to a task on a board', async ({ open }) => {
  const page = await open();
  await page.goto('/');
  await expectAccessible(page);
  await page.getByRole('banner').getByRole('link', { name: 'Create an account' }).click();

  const email = newEmail('Olivia Martins');
  await page.getByLabel('Email address').fill('olivia');
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByText('Enter an email address such as')).toBeVisible();
  await page.getByLabel('Email address').fill(email);
  await page.getByRole('button', { name: 'Create account' }).click();
  await expect(page.getByText(email)).toBeVisible();

  await page.goto(await linkInEmail(email, 'Finish'));
  await page.getByLabel('Your name').fill('Olivia Martins');
  await page.getByLabel('Password', { exact: true }).fill('short');
  await page.getByRole('button', { name: /account/i }).click();
  await expect(page.getByText('Use at least 12 characters')).toBeVisible();
  await expectAccessible(page);
  await page.getByLabel('Password', { exact: true }).fill('nine quiet harbours at dawn');
  await page.getByRole('button', { name: /account/i }).click();

  await page.getByRole('button', { name: 'New organization' }).click();
  await page.getByLabel('Name', { exact: true }).fill('Harbour Works');
  await page.getByRole('button', { name: 'Create organization' }).click();
  await expect(page.getByRole('heading', { name: 'Hello, Olivia' })).toBeVisible();

  await page.getByRole('link', { name: 'Projects', exact: true }).click();
  await page.getByRole('button', { name: 'New project' }).first().click();
  await page.getByLabel('Name', { exact: true }).fill('Website');
  await page.getByRole('button', { name: 'Create project' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Website' })).toBeVisible();

  const todo = page.getByRole('region', { name: 'To do' });
  await todo.getByRole('button', { name: 'Add a task' }).click();
  await page.keyboard.type('Write the first page');
  await page.keyboard.press('Enter');
  await expect(todo.getByRole('link', { name: 'Write the first page' })).toBeVisible();
  await page.reload();
  await expect(todo.getByRole('link', { name: 'Write the first page' })).toBeVisible();
});

test('signing in leads back to where someone wanted to go', async ({ open }) => {
  const ann = await register('Ann Kowalski');
  const page = await open();
  await page.goto('/account/security');
  await expect(page).toHaveURL(/\/login\?next=%2Faccount%2Fsecurity$/);
  await page.getByLabel('Email address').fill(ann.email);
  await page.getByLabel('Password', { exact: true }).fill('wrong password here');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await page.getByLabel('Password', { exact: true }).fill(ann.password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/account\/security$/);

  // The other tab of the same browser notices that this one signed out.
  const second = await page.context().newPage();
  await second.goto('/orgs');
  await expect(second.getByRole('heading', { name: 'Organizations' })).toBeVisible();
  await page.getByRole('button', { name: 'Your account' }).click();
  await page.getByRole('menuitem', { name: 'Sign out' }).click();
  await expect(second).toHaveURL(/\/login/);
});

test('a forgotten password can be replaced', async ({ open }) => {
  const ann = await register('Ann Kowalski');
  const page = await open();
  await page.goto('/login');
  await page.getByRole('link', { name: /forgot/i }).click();
  await expect(page.getByRole('heading', { name: 'Choose a new password' })).toBeVisible();
  await page.getByLabel('Email address').fill(ann.email);
  await page.getByRole('button', { name: 'Email me a link' }).click();
  await page.goto(await linkInEmail(ann.email, 'password'));
  await page.getByLabel('New password').fill('seven new lanterns glow');
  await page.getByRole('button', { name: 'Change password' }).click();
  await page.getByRole('main').getByRole('link', { name: 'Sign in' }).click();
  await page.getByLabel('Email address').fill(ann.email);
  await page.getByLabel('Password', { exact: true }).fill('seven new lanterns glow');
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
  await expect(page).toHaveURL(/\/orgs$/);
});

test('pages that do not exist, or belong to someone else, say so', async ({ open }) => {
  const ann = await register('Ann Kowalski');
  const page = await open(ann);
  const response = await page.goto('/no/such/page');
  expect(response?.status()).toBe(404);
  await expect(page.getByRole('heading', { name: 'There is no page at this address' })).toBeVisible();
  await page.goto('/orgs/0190a000-0000-7000-8000-000000000001/tasks');
  await expect(page.getByText('This organization does not exist, or you are not a member')).toBeVisible();
});

test('every page forbids foreign scripts and frames', async ({ request }) => {
  const [first, second] = await Promise.all([request.get('/login'), request.get('/login')]);
  const policy = first.headers()['content-security-policy'] ?? '';
  expect(policy).toMatch(/script-src 'nonce-[0-9a-f]{32}' 'strict-dynamic';/);
  expect(policy).toContain("frame-ancestors 'none'");
  expect(policy).not.toContain('unsafe');
  expect(second.headers()['content-security-policy']).not.toBe(policy);
  expect(first.headers()['x-content-type-options']).toBe('nosniff');
});
