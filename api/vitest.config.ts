import { defineConfig } from 'vitest/config';
import { testDatabaseUrl } from './test/database.js';

/**
 * Two kinds of shared state decide how the API tests run.
 *
 * - **The database.** Every test file talks to one Postgres. It is the suite's own
 *   (`<name>_test`, recreated by `test/global-setup.ts`), never the app's: a dev server or
 *   a preview worker polls the same publish queue every couple of seconds and claims jobs
 *   a test is still setting up.
 * - **The publish queue.** Inside that database, `runDueJobs` claims any due job in the
 *   table and `cleanupAssets` and `sweepTempMedia` sweep every workspace, so files cannot
 *   run at the same time without one claiming the other's work. They run one after
 *   another. The two that need a database of their own (`publish-worker`,
 *   `worker-startup`) still create and drop one.
 */
export default defineConfig({
  test: {
    fileParallelism: false,
    globalSetup: ['./test/global-setup.ts'],
    env: {
      DATABASE_URL: testDatabaseUrl(),
    },
  },
});
