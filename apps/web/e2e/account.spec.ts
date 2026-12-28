import type { Page } from '@playwright/test';

import { newWorkspace, register, send } from './api.ts';
import { expect, expectAccessible, message, test } from './test.ts';
import { codeOf } from './totp.ts';

/** Turns two-step sign-in on. Gives the key, and the recovery codes. */
async function setUpTwoStep(page: Page): Promise<{ secret: string; codes: string[] }> {
  await page.getByRole('button', { name: 'Set up' }).click();
  await expect(page.getByRole('img', { name: 'Code to scan with an authenticator app' })).toBeVisible();
  const secret = await page.getByRole('dialog').getByRole('code').innerText();
  await page.getByLabel('The 6 digits that the app shows now').fill('000000');
  await page.getByRole('button', { name: 'Turn on' }).click();
  await expect(page.getByRole('alert').getByText('This code is not right')).toBeVisible();
  // Of half a minute ago, which still counts, so that the current one can be used later. Each works once.
  await page.getByLabel('The 6 digits that the app shows now').fill(codeOf(secret, -1));
  await page.getByRole('button', { name: 'Turn on' }).click();
  const list = page.getByRole('dialog', { name: 'Keep these recovery codes' }).getByRole('listitem');
  await expect(list).toHaveCount(10);
  const codes = await list.allInnerTexts();
  await page.getByRole('button', { name: 'I have kept them' }).click();
  await expect(page.getByText('10 recovery codes left')).toBeVisible();
  return { secret, codes };
}

async function signIn(page: Page, { email, password }: { email: string; password: string }): Promise<void> {
  await page.getByLabel('Email address').fill(email);
  await page.getByLabel('Password', { exact: true }).fill(password);
  await page.getByRole('button', { name: 'Sign in', exact: true }).click();
}

test('two-step sign-in asks for a code, and takes a recovery code when the phone is gone', async ({
  open,
}) => {
  const ann = await register('Ann Kowalski');
  const page = await open(ann);
  await page.goto('/account/security');
  const { secret, codes } = await setUpTwoStep(page);

  const other = await open();
  await other.goto('/login');
  await signIn(other, ann);
  await other.getByLabel('Code from your authenticator app').fill(codeOf(secret));
  await expectAccessible(other);
  await other.getByRole('button', { name: 'Verify' }).click();
  await expect(other).toHaveURL(/\/orgs$/);

  const third = await open();
  await third.goto('/login');
  await signIn(third, ann);
  await third.getByLabel('Code from your authenticator app').fill(codes[0] ?? '');
  await third.getByRole('button', { name: 'Verify' }).click();
  await expect(third).toHaveURL(/\/orgs$/);
  await page.reload();
  await expect(page.getByText('9 recovery codes left')).toBeVisible();
});

test('many tabs that open at once share one session, and all follow when it ends', async ({ open }) => {
  const olivia = await register('Olivia Martins');
  const { path } = await newWorkspace(olivia);
  const first = await open(olivia);
  const others = await Promise.all([1, 2, 3, 4].map(() => first.context().newPage()));
  const tabs = [first, ...others];
  // The cookie changes with every use, so they all bring the same one and may not be taken for a thief.
  await Promise.all(tabs.map((tab) => tab.goto(path)));
  for (const tab of tabs) await expect(tab.getByRole('button', { name: /^Your account/ })).toBeVisible();
  await Promise.all(tabs.map((tab) => tab.reload()));
  for (const tab of tabs) await expect(tab.getByRole('button', { name: /^Your account/ })).toBeVisible();

  await first.getByRole('button', { name: /^Your account/ }).click();
  await first.getByRole('menuitem', { name: 'Sign out' }).click();
  for (const tab of tabs) await expect(tab).toHaveURL(/\/login/);
});

test('a new password signs out every other browser at once', async ({ open }) => {
  const ann = await register('Ann Kowalski');
  const { path } = await newWorkspace(ann);
  const other = await open();
  await other.goto('/login');
  await signIn(other, ann);
  await expect(other).toHaveURL(new RegExp(`${path}$`));
  await expect(other.getByRole('heading', { name: 'Hello, Ann' })).toBeVisible();

  const page = await open(ann);
  await page.goto('/account/security');
  await expect(page.getByRole('list', { name: 'Sessions' }).getByRole('listitem')).toHaveCount(2);
  await page.getByRole('button', { name: 'Change password' }).click();
  await page.getByLabel('New password').fill('eleven grey geese fly');
  await page.getByRole('button', { name: 'Save password' }).click();
  await expect(message(page, /^The password is set/)).toBeVisible();
  await expect(page.getByRole('list', { name: 'Sessions' }).getByRole('listitem')).toHaveCount(1);
  await expect(other).toHaveURL(/\/login/);
});

test('an organization that requires two steps leads its members through them', async ({ open }) => {
  const [olivia, ann] = await Promise.all([register('Olivia Martins'), register('Ann Kowalski')]);
  const { path } = await newWorkspace(olivia, [ann]);
  const [hers, theirs] = await Promise.all([open(olivia), open(ann)]);
  await theirs.goto(path);
  await expect(theirs.getByRole('heading', { name: 'Hello, Ann' })).toBeVisible();
  await hers.goto(`${path}/settings/security`);
  await expect(hers.getByRole('switch', { name: 'Require two-step sign-in' })).toBeDisabled();
  await hers.getByRole('main').getByRole('link', { name: 'Set it up' }).click();
  await setUpTwoStep(hers);
  await hers.goto(`${path}/settings/security`);
  await hers.getByRole('switch', { name: 'Require two-step sign-in' }).click();
  await hers.getByRole('button', { name: 'Require it' }).click();
  await expect(message(hers, 'Two-step sign-in is now required')).toBeVisible();

  // Closed for a member without it from the next thing they do.
  await theirs.reload();
  await expect(
    theirs.getByRole('heading', { name: 'This organization needs two-step sign-in' }),
  ).toBeVisible();
  await theirs.getByRole('link', { name: 'Set it up' }).click();
  await setUpTwoStep(theirs);
  await theirs.goto(path);
  await expect(theirs.getByRole('heading', { name: 'Hello, Ann' })).toBeVisible();
});

test('something delicate asks again who is there, and then goes on by itself', async ({ open }) => {
  const ann = await register('Ann Kowalski');
  const page = await open(ann);
  await page.goto('/account/security');
  // As the API answers when the last proof is more than ten minutes old.
  await page.route(
    '**/v1/me/mfa/totp',
    (route) =>
      route.fulfill({
        status: 403,
        headers: {
          'access-control-allow-origin': new URL(page.url()).origin,
          'access-control-allow-credentials': 'true',
        },
        contentType: 'application/problem+json',
        json: {
          type: 'about:blank',
          title: 'Confirm your password to continue',
          status: 403,
          code: 'reauthentication_required',
          requestId: 'test',
        },
      }),
    { times: 1 },
  );
  await page.getByRole('button', { name: 'Set up' }).click();
  const dialog = page.getByRole('dialog', { name: 'Confirm that it is you' });
  await dialog.getByLabel('Your password').fill('not my password');
  await dialog.getByRole('button', { name: 'Confirm' }).click();
  await expect(dialog.getByRole('alert')).toBeVisible();
  await dialog.getByLabel('Your password').fill(ann.password);
  await dialog.getByRole('button', { name: 'Confirm' }).click();
  await expect(page.getByRole('dialog', { name: 'Set up two-step sign-in' })).toBeVisible();
});

test('a changed name shows everywhere, and the chosen colors stay', async ({ open }) => {
  const ann = await register('Ann Kowalski');
  const page = await open(ann, { colorScheme: 'light' });
  await page.goto('/account/profile');
  await page.getByLabel('Name', { exact: true }).fill('Ann Nowak');
  await page.getByRole('button', { name: 'Save' }).click();
  await expect(page.getByRole('button', { name: 'Your account' })).toHaveText('AN');
  expect((await send('GET', '/me', undefined, ann.token)).body['displayName']).toBe('Ann Nowak');

  const paper = () => page.evaluate(() => getComputedStyle(document.body).backgroundColor);
  const light = await paper();
  await page.getByRole('button', { name: 'Your account' }).click();
  await page.getByRole('menuitemradio', { name: 'Dark' }).click();
  await expect.poll(paper).not.toBe(light);
  const dark = await paper();
  await page.reload();
  expect(await paper()).toBe(dark);
});
