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
    // Playwright adds a style when it takes a picture, and the engine of Safari refuses it. It does that while closing, and
    // also after a failure. So a test that has failed there may name this refusal as well.
    const found = [...problems];
    for (const page of pages) await page.context().close();
    expect(found, 'errors in the browser').toEqual([]);
  },
});
export { expect };

async function openPage(browser: Browser, person?: Person, options?: BrowserContextOptions): Promise<Page> {
  const context = await browser.newContext(options);
  // Chrome refuses in silence. An error is what `watch` hears of.
  await context.addInitScript(() => {
    document.addEventListener('securitypolicyviolation', ({ blockedURI, effectiveDirective }) => {
      throw new Error(`The policy of the page refused ${blockedURI} (${effectiveDirective})`);
    });
  });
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

/**
 * An answer above 399, or none at all, which Firefox calls a failed CORS request. Pages show both themselves, and tests
 * check that.
 */
const shownByThePage = /^Failed to load resource|CORS request did not succeed/;

/** Mistakes of React, refused scripts and unhandled errors show up only in the console, where nobody would see them. */
function watch(page: Page, problems: string[]): void {
  page.on('pageerror', (error) => problems.push(error.message));
  page.on('console', (message) => {
    if (message.type() === 'error' && !shownByThePage.test(message.text())) problems.push(message.text());
  });
}

/** The short messages in the corner. Screen readers get a copy elsewhere, so the place is part of the question. */
export const message = (page: Page, text: string | RegExp): Locator =>
  page.getByRole('region', { name: 'Messages' }).getByText(text);

/** Whether something is still appearing. What turns without an end, as while loading, does not count. */
const isMoving = () =>
  !!document.querySelector('[data-starting-style]') ||
  document
    .getAnimations()
    .some((it) => it.playState === 'running' && it.effect?.getComputedTiming().endTime !== Infinity);

/** Checks what a program can check: names, roles, contrast, order of headings and more. In one part, if given its selector. */
export async function expectAccessible(page: Page, part?: string): Promise<void> {
  // A dialog that is still appearing is pale, so its contrast would be too low.
  await expect.poll(() => page.evaluate(isMoving)).toBe(false);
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
