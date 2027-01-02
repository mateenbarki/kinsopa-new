import { z } from 'zod';

/**
 * Empty strings are treated as absent: compose and dashboards both happily hand
 * us `KEY=` and that must never count as configuration.
 */
const optionalString = z
  .string()
  .trim()
  .optional()
  .transform((value) => (value && value.length > 0 ? value : undefined));

const csv = optionalString.transform((value) =>
  value
    ? value
        .split(',')
        .map((part) => part.trim())
        .filter(Boolean)
    : [],
);

const envSchema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().min(1).max(65535).default(8787),
  HOST: optionalString.transform((value) => value ?? '0.0.0.0'),

  DATABASE_URL: z.string().min(1, 'DATABASE_URL is required.'),
  DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(50).default(10),
  /**
   * Applies pending migrations before the API starts serving. On by default: a
   * deploy whose one-off migration job was skipped used to leave the API querying
   * columns its database did not have yet. Set to 0 when the release pipeline
   * runs `db:migrate` itself and the API must never touch the schema.
   */
  AUTO_MIGRATE: z
    .enum(['0', '1'])
    .default('1')
    .transform((value) => value === '1'),

  /** Origins allowed to call the API. Never a wildcard. */
  WEB_ORIGIN: csv,
  /**
   * Clerk user ids that may run operator diagnostics, comma-separated. Not a
   * workspace role: anyone can own a workspace. Empty means nobody.
   */
  ADMIN_USER_IDS: csv,
  API_PUBLIC_URL: optionalString.transform((value) => value ?? 'http://localhost:8787'),
  /**
   * Which build of the image this process is: stamped in at image build time with
   * `--build-arg BUILD_REVISION=…`. Reported on /healthz, so a deployed container
   * can be matched to a commit instead of guessed at.
   */
  BUILD_REVISION: optionalString.transform((value) => value ?? 'unknown'),

  CLERK_SECRET_KEY: optionalString,
  CLERK_JWT_KEY: optionalString,
  CLERK_WEBHOOK_SECRET: optionalString,

  /** Billing. Checkout stays closed until all of these are set. */
  POLAR_ACCESS_TOKEN: optionalString,
  POLAR_WEBHOOK_SECRET: optionalString,
  POLAR_SERVER: z.enum(['sandbox', 'production']).default('sandbox'),
  POLAR_PRODUCT_CREATOR_MONTHLY: optionalString,
  POLAR_PRODUCT_CREATOR_YEARLY: optionalString,
  POLAR_PRODUCT_AGENCY_MONTHLY: optionalString,
  POLAR_PRODUCT_AGENCY_YEARLY: optionalString,

  TOKEN_ENCRYPTION_KEY: optionalString,
  TOKEN_ENCRYPTION_KEY_VERSION: z.coerce.number().int().min(1).max(99).default(1),

  MAX_UPLOAD_MB: z.coerce.number().int().min(1).max(2048).default(250),
  MEDIA_TMP_DIR: optionalString.transform((value) => value ?? '/tmp/kinsopa-media'),

  /**
   * Public base for signed media links, e.g. `https://app.kinsopa.com/api`. The
   * providers fetch media from here, so it must be reachable from the internet.
   */
  MEDIA_PUBLIC_BASE: optionalString,
  /** Signs upload and download links. Falls back to TOKEN_ENCRYPTION_KEY. */
  MEDIA_URL_SECRET: optionalString,
  /** Bytes per resumable upload part. */
  UPLOAD_PART_MB: z.coerce.number().int().min(1).max(64).default(8),

  /**
   * Cloudflare R2: the only media store. Credentials live here and nowhere else.
   * When any of them is missing the API still boots, but every upload and publish
   * answers 503 `media_storage_unavailable` — there is no local disk fallback.
   */
  R2_ACCOUNT_ID: optionalString,
  R2_ACCESS_KEY_ID: optionalString,
  R2_SECRET_ACCESS_KEY: optionalString,
  R2_BUCKET_NAME: optionalString.transform((value) => value ?? 'kinsopa-media-temp'),
  /** Overrides the endpoint derived from R2_ACCOUNT_ID (tests, S3-compatible servers). */
  R2_ENDPOINT: optionalString,
  /**
   * Only for permanent public assets. Temporary publishing media is private and
   * is served through presigned links, never this URL.
   */
  R2_PUBLIC_URL: optionalString,
  /** How long a presigned media link stays valid: the provider's download window. */
  MEDIA_SIGNED_URL_TTL_SECONDS: z.coerce.number().int().min(60).max(604_800).default(21_600),
  /** Hours a temporary publishing object may live; matches the R2 lifecycle rule. */
  R2_TEMP_RETENTION_HOURS: z.coerce.number().int().min(1).max(168).default(24),
  /** Deletion attempts before a failed cleanup is left to the lifecycle rule. */
  R2_DELETE_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(8),
  /** Hours an unreferenced asset is kept before the cleanup sweep removes it. */
  MEDIA_RETENTION_HOURS: z.coerce.number().int().min(1).max(8760).default(720),
  /** Hours the files of a failed post are kept so it can be retried by hand. */
  MEDIA_FAILED_RETENTION_HOURS: z.coerce.number().int().min(1).max(8760).default(168),

  /**
   * Lets the API delete uploaded files no post needs any more, by itself. Off by default,
   * because it cannot be undone: read the report at `GET /v1/admin/media-cleanup` first.
   * Deleting a post, a file, a workspace or an account removes its files either way.
   */
  MEDIA_CLEANUP_ENABLED: z
    .enum(['0', '1'])
    .default('0')
    .transform((value) => value === '1'),

  /**
   * Starts the in-process worker: publish jobs, provider polling and the media
   * cleanup sweep. Runs beside the API, so one service is enough. On unless it is
   * switched off: without a worker every post is accepted and then waits forever.
   */
  WORKER_ENABLED: optionalString
    .transform((value) => value ?? '1')
    .pipe(z.enum(['0', '1']))
    .transform((value) => value === '1'),
  WORKER_INTERVAL_MS: z.coerce.number().int().min(500).max(60000).default(2000),

  QUEUE_ENABLED: z
    .enum(['0', '1'])
    .default('0')
    .transform((value) => value === '1'),

  /**
   * Development-only demo account behind "Demo sign in (dev only)". Production
   * ignores it, so the endpoint is off even if the variable is left set.
   */
  DEMO_SIGN_IN: z
    .enum(['0', '1'])
    .default('0')
    .transform((value) => value === '1'),

  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
});

export type Env = z.infer<typeof envSchema>;

function load(): Env {
  const parsed = envSchema.safeParse(process.env);
  if (!parsed.success) {
    const problems = parsed.error.issues
      .map((issue) => `  - ${issue.path.join('.') || '(root)'}: ${issue.message}`)
      .join('\n');
    // Never echo values — only the names and what is wrong with them.
    console.error(`Invalid environment configuration:\n${problems}`);
    process.exit(1);
  }
  return parsed.data;
}

export const env = load();

export const authConfigured = Boolean(env.CLERK_SECRET_KEY);
export const webhookConfigured = Boolean(env.CLERK_WEBHOOK_SECRET);
/**
 * Decodes TOKEN_ENCRYPTION_KEY. Null when it is absent or is not 32 bytes, so a
 * malformed value reports "not set up" instead of failing mid-flow at the seal.
 */
export function decodeTokenEncryptionKey(value: string | undefined): Buffer | null {
  if (!value) return null;
  const key = /^[0-9a-fA-F]{64}$/.test(value)
    ? Buffer.from(value, 'hex')
    : Buffer.from(value, 'base64');
  return key.length === 32 ? key : null;
}

export const tokenEncryptionConfigured = decodeTokenEncryptionKey(env.TOKEN_ENCRYPTION_KEY) !== null;

/** The demo account is a development tool: production never exposes it. */
export const demoSignInEnabled = env.NODE_ENV !== 'production' && env.DEMO_SIGN_IN;

/**
 * Key used to sign media links: its own secret when set, otherwise the token
 * key so a single-secret deployment still works. Null means media links cannot
 * be signed and the pipeline reports that instead of serving unauthenticated files.
 */
export const mediaSigningKey: Buffer | null = (() => {
  const raw = env.MEDIA_URL_SECRET ?? env.TOKEN_ENCRYPTION_KEY;
  if (!raw) return null;
  if (/^[0-9a-fA-F]{64}$/.test(raw)) return Buffer.from(raw, 'hex');
  const decoded = Buffer.from(raw, 'base64');
  return decoded.length >= 32 ? decoded.subarray(0, 32) : Buffer.from(raw, 'utf8').subarray(0, 32);
})();

export interface R2Config {
  accountId: string;
  accessKeyId: string;
  secretAccessKey: string;
  bucket: string;
  endpoint: string;
}

/**
 * The R2 configuration, or null when the credentials are incomplete. Never
 * logged: `endpoint` is derived from the account id, the keys stay in the
 * environment.
 */
export const r2Config: R2Config | null = (() => {
  const { R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME } = env;
  if (!R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !R2_BUCKET_NAME) {
    return null;
  }
  return {
    accountId: R2_ACCOUNT_ID,
    accessKeyId: R2_ACCESS_KEY_ID,
    secretAccessKey: R2_SECRET_ACCESS_KEY,
    bucket: R2_BUCKET_NAME,
    endpoint: (env.R2_ENDPOINT ?? `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`).replace(
      /\/+$/,
      '',
    ),
  };
})();

/**
 * A configured origin, normalised to scheme + host + port. Wildcards and values
 * that are not plain http(s) origins are dropped: the API answers credentialed
 * CORS requests, so `*` must never reach the allowlist.
 */
function normalizeOrigin(value: string): string | null {
  const trimmed = value.trim().replace(/\/+$/, '');
  if (!trimmed || trimmed.includes('*')) return null;
  try {
    const url = new URL(trimmed);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    return url.origin;
  } catch {
    return null;
  }
}

/** Default origin used when WEB_ORIGIN is unset, so local dev still works. */
export const allowedOrigins = env.WEB_ORIGIN.length
  ? env.WEB_ORIGIN.map(normalizeOrigin).filter((origin): origin is string => origin !== null)
  : ['http://localhost:5173', 'http://localhost:3000'];
