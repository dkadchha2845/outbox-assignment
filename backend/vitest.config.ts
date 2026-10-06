import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          include: ['test/unit/**/*.test.ts'],
          environment: 'node',
        },
      },
      {
        test: {
          name: 'integration',
          // `acceptance` holds the tests named in docs/QA_CHECKLIST.md (AT-1 to
          // AT-10). They use the same infrastructure and rules as the rest.
          include: ['test/integration/**/*.test.ts', 'test/acceptance/**/*.test.ts'],
          environment: 'node',
          globalSetup: ['test/helpers/global-setup.ts'],
          // These suites share one PostgreSQL database and truncate it between
          // tests, so test files must not run at the same time.
          fileParallelism: false,
          testTimeout: 15_000,
          hookTimeout: 30_000,
        },
      },
    ],
  },
});
