import { buildApp } from './app.js';
import { env } from './env.js';
import { closeDatabase } from './db/client.js';
import { runMigrations } from './db/migrations.js';
import { startQueue, stopQueue } from './jobs/queue.js';
import { startWorker, stopWorker } from './publish/worker.js';

// The schema has to be the one this build expects before a single query runs.
// Migrations are additive and tracked, and the advisory lock serialises instances
// that start together, so this is safe to do on every boot.
if (env.AUTO_MIGRATE) {
  try {
    await runMigrations();
    console.log('[db] migrations applied');
  } catch (error) {
    console.error(
      '[db] migration failed:',
      error instanceof Error ? error.message : 'unknown error',
    );
    // Serving on a schema this code does not understand fails every request that
    // touches the new columns; exiting lets the platform retry instead.
    process.exit(1);
  }
}

const app = await buildApp();

try {
  await app.listen({ port: env.PORT, host: env.HOST });
} catch (error) {
  app.log.error({ err: { message: error instanceof Error ? error.message : 'unknown' } }, 'listen failed');
  process.exit(1);
}

// Publish jobs, provider polling and the media sweep run in this process, so a
// scheduled post goes out with no browser open and no second service to deploy.
// Before the optional queue, which no publish job depends on.
if (env.WORKER_ENABLED) {
  startWorker(app.log);
} else {
  app.log.warn(
    'publish.worker_disabled: WORKER_ENABLED=0, so this process publishes nothing. Posts stay on ' +
      '"Waiting" unless another instance runs the worker.',
  );
}

// The queue runs in this process at launch; phase 3 can split it into its own
// service by starting the same worker module with QUEUE_ENABLED=1 and no HTTP.
if (env.QUEUE_ENABLED) {
  await startQueue(app.log);
}

let shuttingDown = false;

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  app.log.info(`received ${signal}, shutting down`);

  const timer = setTimeout(() => {
    app.log.error('shutdown timed out');
    process.exit(1);
  }, 15000);
  timer.unref();

  try {
    await stopWorker(app.log);
    await stopQueue();
    await app.close();
    await closeDatabase();
    process.exit(0);
  } catch (error) {
    app.log.error({ err: { message: error instanceof Error ? error.message : 'unknown' } }, 'shutdown failed');
    process.exit(1);
  }
}

process.on('SIGTERM', () => void shutdown('SIGTERM'));
process.on('SIGINT', () => void shutdown('SIGINT'));
