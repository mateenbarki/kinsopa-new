import { closeDatabase } from './client.js';
import { runMigrations } from './migrations.js';

try {
  await runMigrations();
  console.log('[db] migrations applied');
} catch (error) {
  console.error('[db] migration failed:', error instanceof Error ? error.message : error);
  process.exitCode = 1;
} finally {
  await closeDatabase();
}
