import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // `--coverage` on any of the test scripts. Everything under src/ is
    // counted, also files no test loads, so that an untested module shows as
    // 0% and not as absent. Processes a test starts (src/server.ts and
    // src/worker.ts, run as children) are not instrumented: what they execute
    // is counted only where an in-process test executes it too.
    coverage: {
      provider: 'v8',
      include: ['src/**/*.ts'],
      exclude: ['src/generated/**'],
      reporter: ['text-summary', 'json-summary', 'html'],
      reportsDirectory: 'coverage',
    },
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
