/**
 * Applying migrations, from the release job and from the API itself.
 *
 * `pnpm db:migrate` (or `node dist/db/migrate.js` in the production image) is the
 * documented release step, and `server.ts` runs the same function before it starts
 * serving when `AUTO_MIGRATE` is on — the default. A deploy that skipped the job
 * therefore cannot leave the API querying columns its database does not have.
 *
 * Two rules make that safe:
 *
 * - **Serialised.** Several API instances starting at once each try to migrate;
 *   a session-level advisory lock means one does the work and the others wait for
 *   it, then find nothing pending.
 * - **Tracked.** Drizzle records every applied file in `drizzle.__drizzle_migrations`
 *   and runs each one once, so this is idempotent. The migrations themselves are
 *   additive (new tables, new nullable columns): nothing here drops or rewrites a
 *   row of user data.
 */

import { fileURLToPath } from 'node:url';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { db, pool } from './client.js';

const migrationsFolder = fileURLToPath(new URL('../../drizzle', import.meta.url));

/** An arbitrary constant: only the API's own instances contend for it. */
const MIGRATION_LOCK_KEY = 4_927_381_001;

export async function runMigrations(): Promise<void> {
  const client = await pool.connect();
  try {
    await client.query('select pg_advisory_lock($1)', [MIGRATION_LOCK_KEY]);
    await migrate(db, { migrationsFolder });
  } finally {
    await client.query('select pg_advisory_unlock($1)', [MIGRATION_LOCK_KEY]).catch(() => {});
    client.release();
  }
}
