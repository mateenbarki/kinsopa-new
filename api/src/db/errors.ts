/**
 * The database error behind a failed statement, in the words PostgreSQL uses.
 *
 * Drizzle wraps every failed query in its own error whose message is the SQL with
 * the parameters inlined — `Failed query: select ... from "posts" where ...`. The
 * reason lives on `cause`: the SQLSTATE, the missing column, the constraint. That
 * is why a database one migration behind used to surface as nothing but a query
 * string with no clue what was wrong.
 *
 * `describeDatabaseError` walks the cause chain and collects those fields so they
 * are logged. They never reach a client: the response stays a short message.
 */

import { scrub } from '../publish/adapters/http.js';

/**
 * The PostgreSQL error fields worth keeping. `code` is deliberately not one of
 * them: the request logger redacts every `*.code` (OAuth codes travel there), and
 * the SQLSTATE is logged as `sqlstate` instead so it survives.
 */
const FIELDS = [
  'detail',
  'hint',
  'schema',
  'table',
  'column',
  'constraint',
  'routine',
  'severity',
  'position',
] as const;

export type DatabaseErrorDetail = Partial<Record<(typeof FIELDS)[number], string>> & {
  /** `code` when it really is a SQLSTATE, kept apart from socket error codes. */
  sqlstate?: string;
};

/** A SQLSTATE is exactly five characters; `ECONNREFUSED` and friends are not. */
function asSqlState(code: string | undefined): string | undefined {
  return code && /^[0-9A-Z]{5}$/.test(code) ? code : undefined;
}

/**
 * Fields from the outermost error and up to four of its causes. Values are passed
 * through `scrub` because a `detail` can quote the row that failed.
 */
export function describeDatabaseError(error: unknown): DatabaseErrorDetail {
  const detail: DatabaseErrorDetail = {};
  let current: unknown = error;

  for (let depth = 0; depth < 5 && current && typeof current === 'object'; depth += 1) {
    const fields = current as Record<string, unknown>;
    for (const field of FIELDS) {
      const value = fields[field];
      if (detail[field] === undefined && typeof value === 'string' && value.length > 0) {
        detail[field] = scrub(value);
      }
    }
    if (detail.sqlstate === undefined && typeof fields.code === 'string') {
      const sqlstate = asSqlState(fields.code);
      if (sqlstate) detail.sqlstate = sqlstate;
    }
    current = (fields as { cause?: unknown }).cause;
  }

  return detail;
}

/**
 * SQLSTATEs that mean "this database is not the schema the code expects": a
 * missing table or column, no permission on it, an operator or schema that is not
 * there. They are answered with a retryable 503 rather than a bare 500, because
 * the fix is a migration or a grant, not another attempt at the same request.
 */
const SCHEMA_PROBLEMS = new Set(['42P01', '42703', '42501', '42883', '3F000']);

export function isSchemaProblem(detail: DatabaseErrorDetail): boolean {
  return detail.sqlstate !== undefined && SCHEMA_PROBLEMS.has(detail.sqlstate);
}
