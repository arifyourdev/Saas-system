import { linkInEmail, newEmail, newWorkspace, register } from './api.ts';
import { expect, message, test } from './test.ts';

test('an invitation leads a new colleague into the organization', async ({ open }) => {
  const olivia = await register('Olivia Martins');
  const { path } = await newWorkspace(olivia);
  const hers = await open(olivia);
  await hers.goto(`${path}/members`);
  const email = newEmail('Ben Okafor');
  await hers.getByRole('button', { name: 'Invite' }).click();
  await hers.getByLabel('Email address').fill(email);
  await hers.getByRole('button', { name: 'Send invitation' }).click();
  await expect(hers.getByRole('list', { name: 'Open invitations' }).getByText(email)).toBeVisible();

  const theirs = await open();
  await theirs.goto(await linkInEmail(email, 'Harbour Works'));
  await expect(theirs.getByRole('main')).toContainText(
    `Olivia Martins invites ${email} to join Harbour Works`,
  );
  await theirs.getByRole('link', { name: 'Create an account' }).click();
  await expect(theirs.getByLabel('Email address')).toHaveValue(email);
  await theirs.getByRole('button', { name: 'Create account' }).click();
  await theirs.goto(await linkInEmail(email, 'Finish'));
  await theirs.getByLabel('Your name').fill('Ben Okafor');
  await theirs.getByLabel('Password', { exact: true }).fill('three slow ferries leave');
  await theirs.getByRole('button', { name: 'Create account' }).click();
  // Needs no second visit to the mailbox: the address is known to be theirs.
  await theirs
    .getByRole('list', { name: 'Invitations for you' })
    .getByRole('button', { name: 'Join' })
    .click();
  await expect(theirs.getByRole('heading', { name: 'Hello, Ben' })).toBeVisible();

  // Shows up for the one who invited, who did nothing.
  await expect(hers.getByRole('row', { name: /Ben Okafor/ })).toBeVisible();
  await expect(hers.getByRole('list', { name: 'Open invitations' })).toBeHidden();
});

test('a role decides at once what someone can do, and leaving closes the page', async ({ open }) => {
  const [olivia, ann] = await Promise.all([register('Olivia Martins'), register('Ann Kowalski')]);
  const { path } = await newWorkspace(olivia, [ann]);
  const [hers, theirs] = await Promise.all([open(olivia), open(ann)]);
  await Promise.all([hers.goto(`${path}/members`), theirs.goto(`${path}/settings/general`)]);
  const settings = theirs.getByRole('navigation', { name: 'Settings' });
  await expect(settings.getByRole('link', { name: 'General' })).toBeVisible();
  await expect(settings.getByRole('link', { name: 'Audit log' })).toBeHidden();

  await hers.getByRole('combobox', { name: 'Role of Ann Kowalski' }).click();
  await hers.getByRole('option', { name: /^Admin/ }).click();
  await expect(message(hers, 'The role of Ann Kowalski is changed')).toBeVisible();
  await expect(settings.getByRole('link', { name: 'Audit log' })).toBeVisible();

  await hers.getByRole('button', { name: 'Actions for Ann Kowalski' }).click();
  await hers.getByRole('menuitem', { name: 'Remove' }).click();
  await hers.getByRole('button', { name: 'Remove member' }).click();
  await expect(hers.getByRole('row', { name: /Ann Kowalski/ })).toBeHidden();
  await expect(theirs.getByText('or you are not a member of it any more')).toBeVisible();
});

test('a full plan says so where someone is invited, and leads to the plans', async ({ open }) => {
  const olivia = await register('Olivia Martins');
  const { path, call } = await newWorkspace(olivia);
  const { data } = await call('GET', '/roles');
  const roleId = (data as { id: string; name: string }[]).find(({ name }) => name === 'Member')?.id;
  // With the owner the five seats of the Free plan.
  for (const name of ['Ann', 'Ben', 'Cleo', 'Dana']) {
    await call('POST', '/invitations', { email: newEmail(name), roleId });
  }
  const page = await open(olivia);
  await page.goto(`${path}/members`);
  await page.getByRole('button', { name: 'Invite' }).click();
  await page.getByLabel('Email address').fill(newEmail('Eve'));
  await page.getByRole('button', { name: 'Send invitation' }).click();
  await page.getByRole('alert').getByRole('link', { name: 'See plans' }).click();
  await expect(page.getByRole('heading', { name: 'Your plan' })).toBeVisible();
  await expect(page.getByRole('meter', { name: 'Members' })).toHaveAttribute('aria-valuenow', '5');
});

test('an organization can make a role of its own', async ({ open }) => {
  const [olivia, ann] = await Promise.all([register('Olivia Martins'), register('Ann Kowalski')]);
  const { path } = await newWorkspace(olivia, [ann]);
  const page = await open(olivia);
  await page.goto(`${path}/settings/roles`);
  await page.getByRole('button', { name: 'New role' }).first().click();
  await page.getByLabel('Name', { exact: true }).fill('Bookkeeper');
  await page
    .getByRole('checkbox', { name: /billing|plan/i })
    .first()
    .check();
  await page.getByRole('button', { name: 'Create role' }).click();
  await expect(page.getByText('Bookkeeper').first()).toBeVisible();
  await page.goto(`${path}/members`);
  await page.getByRole('combobox', { name: 'Role of Ann Kowalski' }).click();
  await page.getByRole('option', { name: 'Bookkeeper' }).click();
  await expect(page.getByRole('combobox', { name: 'Role of Ann Kowalski' })).toHaveText('Bookkeeper');
});
