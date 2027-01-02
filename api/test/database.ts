/**
 * Which database the API tests use.
 *
 * They must not use the database the app runs on. A dev server, a preview or a deployed
 * worker polls the same publish queue every couple of seconds and claims whatever job it
 * finds — including one a test is still setting up, which it then runs, fails or marks
 * failed behind the test's back. That is what made `publish-engine`'s "keeps the file of a
 * failed destination" and `asset-retention`'s "removes nothing while it is off" fail now
 * and then, with nothing wrong in either assertion.
 *
 * So a test run works on its own database: the configured name with a `_test` suffix,
 * created and migrated by `test/global-setup.ts`. A name that already ends in `_test`
 * (CI sets `kinsopa_test`) is left as it is, so this can be derived more than once.
 */

function urlOf(configured: string): URL {
  return new URL(configured);
}

function nameOf(url: URL): string {
  return url.pathname.replace(/^\//, '').replace(/_test$/, '') || 'kinsopa';
}

/** The database the tests create, migrate and work in. */
export function testDatabaseUrl(): string {
  const configured = process.env.DATABASE_URL;
  if (!configured) {
    throw new Error('DATABASE_URL is not set: the API tests need a Postgres to create their database on.');
  }
  const url = urlOf(configured);
  url.pathname = `/${nameOf(url)}_test`;
  return url.toString();
}

/** The maintenance database the test database is created from. */
export function adminDatabaseUrl(): string {
  const url = urlOf(testDatabaseUrl());
  url.pathname = '/postgres';
  return url.toString();
}

/** The name of the test database, unquoted. */
export function testDatabaseName(): string {
  return new URL(testDatabaseUrl()).pathname.replace(/^\//, '');
}
