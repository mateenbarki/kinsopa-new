import { buildApp } from './app.js';
import { env } from './env.js';
import { closeDatabase } from './db/client.js';
import { startQueue, stopQueue } from './jobs/queue.js';
import { startWorker, stopWorker } from './publish/worker.js';

const app = await buildApp();

try {
  await app.listen({ port: env.PORT, host: env.HOST });
} catch (error) {
  app.log.error({ err: { message: error instanceof Error ? error.message : 'unknown' } }, 'listen failed');
  process.exit(1);
}

// The queue runs in this process at launch; phase 3 can split it into its own
// service by starting the same worker module with QUEUE_ENABLED=1 and no HTTP.
if (env.QUEUE_ENABLED) {
  await startQueue(app.log);
}

// Publish jobs, provider polling and the media sweep run in this process, so a
// scheduled post goes out with no browser open and no second service to deploy.
if (env.WORKER_ENABLED) {
  startWorker(app.log);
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
    await stopWorker();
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
