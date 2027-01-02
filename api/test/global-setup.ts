/**
 * Recreates the test database before a run, so the suite starts from nothing no matter
 * what the previous run, a dev server or a preview left behind.
 *
 * Every file calls `seedPlans()` itself, so an empty database is what the tests expect.
 */
import { Client } from 'pg';
import { adminDatabaseUrl, testDatabaseName, testDatabaseUrl } from './database.js';

export default async function setup(): Promise<() => Promise<void>> {
  const database = testDatabaseName();
  const admin = new Client({ connectionString: adminDatabaseUrl() });
  await admin.connect();
  try {
    // `force` closes the connections a previous run left open (Postgres 13 and later).
    await admin.query(`drop database if exists "${database}" with (force)`);
    await admin.query(`create database "${database}"`);
  } finally {
    await admin.end();
  }

  // `client.js` builds its pool from the environment when it is imported, so the test
  // database has to be in place first.
  process.env.DATABASE_URL = testDatabaseUrl();
  const { closeDatabase } = await import('../src/db/client.js');
  const { runMigrations } = await import('../src/db/migrations.js');
  await runMigrations();

  return async () => {
    await closeDatabase();
  };
}
