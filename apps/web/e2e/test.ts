import AxeBuilder from '@axe-core/playwright';
import {
  test as base,
  expect,
  type Browser,
  type BrowserContextOptions,
  type Locator,
  type Page,
} from '@playwright/test';

import type { Person } from './api.ts';
import { urls } from './stack.ts';

interface Fixtures {
  /** A browser of their own, already signed in if a person is given. */
  open: (person?: Person, options?: BrowserContextOptions) => Promise<Page>;
}

export const test = base.extend<Fixtures>({
  open: async ({ browser }, use) => {
    const pages: Page[] = [];
    const problems: string[] = [];
    await use(async (person, options) => {
      const page = await openPage(browser, person, options);
      watch(page, problems);
      pages.push(page);
      return page;
    });
    for (const page of pages) await page.context().close();
    expect(problems, 'errors in the browser').toEqual([]);
  },
});
export { expect };

async function openPage(browser: Browser, person?: Person, options?: BrowserContextOptions): Promise<Page> {
  const context = await browser.newContext(options);
  if (person) {
    await context.addCookies(
      person.cookies.map((cookie) => {
        const [pair = ''] = cookie.split(';');
        const at = pair.indexOf('=');
        const path = /path=([^;]+)/i.exec(cookie)?.[1] ?? '/';
        return {
          name: pair.slice(0, at),
          value: pair.slice(at + 1),
          domain: new URL(urls.api).hostname,
          ...{ path, httpOnly: true, sameSite: 'Strict' as const },
        };
      }),
    );
  }
  return await context.newPage();
}

/** Mistakes of React, refused scripts and unhandled errors show up only in the console, where nobody would see them. */
function watch(page: Page, problems: string[]): void {
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    // The browser reports every answer above 399. Pages show those themselves, and tests check that.
    if (message.type() === 'error' && !message.text().startsWith('Failed to load resource')) {
      problems.push(message.text());
    }
  });
}

/** The short messages in the corner. Screen readers get a copy elsewhere, so the place is part of the question. */
export const message = (page: Page, text: string | RegExp): Locator =>
  page.getByRole('region', { name: 'Messages' }).getByText(text);

/** Checks what a program can check: names, roles, contrast, order of headings and more. In one part, if given its selector. */
export async function expectAccessible(page: Page, part?: string): Promise<void> {
  const axe = new AxeBuilder({ page });
  if (part) axe.include(part);
  const { violations } = await axe
    .withTags(['wcag2a', 'wcag2aa', 'wcag21a', 'wcag21aa', 'wcag22aa', 'best-practice'])
    .analyze();
  const found = violations.map(
    ({ id, nodes }) => `${id}: ${nodes.map(({ html }) => html.slice(0, 160)).join(' | ')}`,
  );
  // Goes on after a finding, so that one run shows all of them.
  expect.soft(found, `accessibility of ${page.url()}`).toEqual([]);
}
