import { defineConfig } from '@playwright/test';

import { urls } from './e2e/stack.ts';

const inCi = !!process.env['CI'];

export default defineConfig({
  testDir: 'e2e',
  // Starts everything once: databases, API, worker, realtime and the built web app.
  globalSetup: './e2e/setup.ts',
  fullyParallel: true,
  workers: inCi ? 2 : 4,
  // A test that passes only sometimes is a finding, so it is reported and not repeated in silence.
  retries: 0,
  forbidOnly: inCi,
  timeout: 45_000,
  expect: { timeout: 8_000 },
  reporter: inCi ? [['github'], ['html', { open: 'never' }]] : 'list',
  use: {
    baseURL: urls.web,
    // The browser of this computer, so that nobody has to download another. A server installs its own.
    channel: inCi ? undefined : 'chrome',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
});
