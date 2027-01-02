import { defineConfig } from 'vitest/config';

/**
 * The API tests share one Postgres database and one publish queue, so files must not run
 * at the same time: `runDueJobs` claims any due job in the table, `cleanupAssets` and
 * `sweepTempMedia` sweep every workspace, and a file that starts the worker claims the
 * jobs a file in another process is still setting up. That is what made
 * `publish-engine`'s "keeps the file of a failed destination" and `asset-retention`'s
 * "removes nothing while it is off" fail now and then, with nothing wrong in either
 * assertion.
 *
 * Files run one after another instead. The two that need a database of their own
 * (`publish-worker`, `worker-startup`) still create and drop one.
 */
export default defineConfig({
  test: {
    fileParallelism: false,
  },
});
