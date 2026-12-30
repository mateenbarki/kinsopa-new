import type { PgBoss } from 'pg-boss';
import type { FastifyBaseLogger } from 'fastify';
import { env } from '../env.js';

let boss: PgBoss | null = null;

/**
 * Postgres-backed queue (pg-boss). No Redis anywhere in this system.
 *
 * No job types are registered yet: publishing jobs arrive with the publishing
 * engine in phase 3, which calls `getQueue().send('publish.variant', ...)`.
 * Keeping the bootstrap here means the API and the worker can share one process
 * now and split into two services later without moving code.
 */
export async function startQueue(log: FastifyBaseLogger): Promise<PgBoss | null> {
  if (boss) return boss;

  const { default: PgBossClient } = await import('pg-boss');
  boss = new PgBossClient({
    connectionString: env.DATABASE_URL,
    schema: 'pgboss',
    application_name: 'kinsopa-worker',
  });

  boss.on('error', (error: Error) => {
    log.error({ err: { message: error.message } }, 'queue error');
  });

  await boss.start();
  log.info('queue started (no job types registered yet)');
  return boss;
}

export async function stopQueue(): Promise<void> {
  if (!boss) return;
  await boss.stop({ graceful: true, timeout: 10000 });
  boss = null;
}

export function getQueue(): PgBoss | null {
  return boss;
}
