import { defineConfig } from '@playwright/test';

import { urls } from './e2e/stack.ts';

const inCi = !!process.env['CI'];
/** `TEST_BROWSER=firefox` or `webkit`, the engine of Safari. */
const browserName = (process.env['TEST_BROWSER'] ?? 'chromium') as 'chromium' | 'firefox' | 'webkit';

export default defineConfig({
  testDir: 'e2e',
  // Starts everything once: databases, API, worker, realtime and the built web app.
  globalSetup: './e2e/setup.ts',
  fullyParallel: true,
  // Four take as long as two on a laptop with six cores, because servers and databases need the rest.
  workers: 2,
  // A test that passes only sometimes is a finding, so it is reported and not repeated in silence.
  retries: 0,
  forbidOnly: inCi,
  timeout: 45_000,
  expect: { timeout: 8_000 },
  reporter: inCi ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: urls.web,
    browserName,
    // The browser of this computer, so that nobody has to download another. A server installs its own.
    channel: inCi || browserName !== 'chromium' ? undefined : 'chrome',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
});
