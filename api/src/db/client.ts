import { drizzle } from 'drizzle-orm/node-postgres';
import { Pool } from 'pg';
import { env } from '../env.js';
import * as schema from './schema.js';

export const pool = new Pool({
  connectionString: env.DATABASE_URL,
  max: env.DATABASE_POOL_MAX,
  application_name: 'kinsopa-api',
  // Without these a database that is unreachable or wedged leaves requests
  // waiting forever, which a client can only show as an endless loading screen.
  // Failing fast turns that into a 500 the UI can report with a retry.
  connectionTimeoutMillis: 10_000,
  idleTimeoutMillis: 30_000,
  query_timeout: 15_000,
  statement_timeout: 15_000,
});

pool.on('error', (error) => {
  console.error('[db] idle client error', error instanceof Error ? error.message : error);
});

export const db = drizzle(pool, { schema });

export type Database = typeof db;

export async function pingDatabase(): Promise<boolean> {
  try {
    await pool.query('select 1');
    return true;
  } catch {
    return false;
  }
}

export async function closeDatabase(): Promise<void> {
  await pool.end();
}
