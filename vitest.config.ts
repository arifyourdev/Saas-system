import { defineConfig } from 'vitest/config';

const integration = {
  globalSetup: ['apps/core/test/integration/environment.ts'],
  testTimeout: 20_000,
  hookTimeout: 20_000,
};
/** These start workers and look inside the queues, so another file's worker would take their events. */
const exclusive = ['apps/core/test/integration/events.test.ts', 'apps/core/test/integration/process.test.ts'];

export default defineConfig({
  test: {
    // For finding what no test reaches, not a number to reach. Pages are missing here, because a real browser tests them.
    coverage: {
      provider: 'v8',
      include: ['apps/core/src/**/*.ts', 'apps/web/src/{api,lib,live,session}/**/*.ts'],
      exclude: ['apps/core/src/platform/database/schema.ts', 'apps/web/src/api/schema.d.ts'],
      reporter: ['text-summary', 'json', 'html'],
    },
    projects: [
      {
        resolve: { alias: [{ find: /^@\//, replacement: `${import.meta.dirname}/apps/web/src/` }] },
        test: { name: 'unit', include: ['apps/*/test/unit/**/*.test.ts'] },
      },
      {
        test: {
          ...integration,
          name: 'integration',
          include: ['apps/*/test/integration/**/*.test.ts'],
          exclude: exclusive,
          maxWorkers: 4,
          sequence: { groupOrder: 1 },
        },
      },
      {
        test: {
          ...integration,
          name: 'integration-exclusive',
          include: exclusive,
          fileParallelism: false,
          sequence: { groupOrder: 2 },
        },
      },
    ],
  },
});
