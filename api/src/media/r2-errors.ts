/**
 * What an R2 failure was, in fields that are safe to log.
 *
 * The SDK's exception is never serialised whole. Besides the message it can
 * carry the response headers, the access key id and the string that was signed,
 * so the fields below are picked by name and everything else is left behind.
 *
 * `errorCode` is a top-level field on purpose: the request logger redacts every
 * nested `*.code`, because OAuth codes travel under that name.
 */

import { scrub } from '../publish/adapters/http.js';

export type R2ErrorCategory =
  | 'authentication'
  | 'authorization'
  | 'signature'
  | 'bucket'
  | 'not_found'
  | 'network'
  | 'throttling'
  | 'server'
  | 'unknown';

interface SdkErrorFields {
  name?: string;
  message?: string;
  stack?: string;
  Code?: unknown;
  code?: unknown;
  cause?: unknown;
  query?: unknown;
  params?: unknown;
  $metadata?: {
    httpStatusCode?: number;
    requestId?: string;
    extendedRequestId?: string;
    cfId?: string;
    attempts?: number;
    totalRetryDelay?: number;
  };
  $response?: { headers?: Record<string, string> };
}

const CATEGORY_BY_CODE: Record<string, R2ErrorCategory> = {
  Unauthorized: 'authentication',
  InvalidAccessKeyId: 'authentication',
  ExpiredToken: 'authentication',
  InvalidToken: 'authentication',
  CredentialsProviderError: 'authentication',
  AccessDenied: 'authorization',
  Forbidden: 'authorization',
  NotEntitled: 'authorization',
  SignatureDoesNotMatch: 'signature',
  AuthorizationHeaderMalformed: 'signature',
  RequestTimeTooSkewed: 'signature',
  RequestExpired: 'signature',
  ExpiredRequest: 'signature',
  NoSuchBucket: 'bucket',
  InvalidBucketName: 'bucket',
  PermanentRedirect: 'bucket',
  NoSuchKey: 'not_found',
  NoSuchUpload: 'not_found',
  NotFound: 'not_found',
  TooManyRequests: 'throttling',
  SlowDown: 'throttling',
  TimeoutError: 'network',
};

const NETWORK_CODE =
  /^(ECONN|ENOTFOUND|EAI_|ETIMEDOUT|EPIPE|EHOSTUNREACH|ENETUNREACH|EPROTO|CERT_|ERR_TLS|ERR_SSL|UND_ERR|DEPTH_ZERO|SELF_SIGNED|UNABLE_TO)/;

const DIAGNOSIS: Partial<Record<R2ErrorCategory, string>> = {
  authentication: 'R2 did not recognise the access key. Check R2_ACCESS_KEY_ID and that the token still exists.',
  // R2 does not say which of these it was, so the log must not pretend to know.
  authorization:
    'R2 refused the request and does not say why. Check the token permission and bucket scope, ' +
    'R2_BUCKET_NAME, R2_SECRET_ACCESS_KEY, any IP filter on the token, and whether the bucket has ' +
    'a jurisdiction that needs its own R2_ENDPOINT.',
  signature: 'The signature was rejected. Check R2_SECRET_ACCESS_KEY and the server clock.',
  bucket: 'The bucket was not found at this endpoint. Check R2_BUCKET_NAME, R2_ACCOUNT_ID and R2_ENDPOINT.',
  network: 'No answer came from R2. Check R2_ACCOUNT_ID, R2_ENDPOINT, DNS and outbound access.',
};

/** Failures that the same request with the same settings will always repeat. */
const PERMANENT: ReadonlySet<R2ErrorCategory> = new Set([
  'authentication',
  'authorization',
  'signature',
  'bucket',
]);

/** False for a failure that may not happen again: the caller should keep its work. */
export function isPermanentR2Error(error: unknown): boolean {
  return PERMANENT.has(classifyR2Error(error));
}

const protectedValues = new Set<string>();

/** Registers credentials that must be removed from any text that is logged. */
export function hideFromLogs(...values: string[]): void {
  for (const value of values) if (value.length >= 8) protectedValues.add(value);
}

export function redact(text: string): string {
  let safe = scrub(text)
    .replace(/(X-Amz-[A-Za-z-]+)=[^&\s"'<]+/gi, '$1=[redacted]')
    .replace(/([?&]sig)=[^&\s"'<]+/g, '$1=[redacted]')
    .replace(/AWS4-HMAC-SHA256[^\n]*/g, '[redacted]')
    .replace(/Bearer\s+\S+/gi, 'Bearer [redacted]');
  for (const value of protectedValues) safe = safe.replaceAll(value, '[redacted]');
  return safe;
}

function fieldsOf(error: unknown): SdkErrorFields {
  return error && typeof error === 'object' ? (error as SdkErrorFields) : {};
}

function codeOf(fields: SdkErrorFields): string | undefined {
  if (typeof fields.Code === 'string') return fields.Code;
  if (typeof fields.code === 'string') return fields.code;
  return fields.$metadata ? fields.name : undefined;
}

export function classifyR2Error(error: unknown): R2ErrorCategory {
  const fields = fieldsOf(error);
  const code = codeOf(fields);
  const status = fields.$metadata?.httpStatusCode;

  const known = CATEGORY_BY_CODE[code ?? ''] ?? CATEGORY_BY_CODE[fields.name ?? ''];
  if (known) return known;
  // R2 reports a malformed access key id as InvalidArgument, not as a 401.
  if (status === 400 && /credential|access key/i.test(fields.message ?? '')) return 'authentication';
  if (status === 401) return 'authentication';
  if (status === 403) return 'authorization';
  if (status === 404) return 'not_found';
  if (status === 429) return 'throttling';
  if (status !== undefined && status >= 500) return 'server';
  if (code && NETWORK_CODE.test(code)) return 'network';
  // Node wraps several connection attempts in one error whose cause has the code.
  return fields.cause ? classifyR2Error(fields.cause) : 'unknown';
}

/** The loggable description of any error, with the SDK's own metadata when present. */
export function describeError(error: unknown): Record<string, unknown> {
  let fields = fieldsOf(error);
  // Drizzle's message is the SQL with its parameters inlined, which would put the
  // user's file name in the log. The database's own error is underneath it.
  if (fields.query !== undefined && fields.params !== undefined && fields.cause) {
    fields = fieldsOf(fields.cause);
  }
  const metadata = fields.$metadata;
  return {
    errorName: fields.name ?? 'Error',
    errorCode: codeOf(fields),
    errorMessage: redact(fields.message ?? String(error)),
    errorStack: fields.stack ? redact(fields.stack) : undefined,
    ...(metadata
      ? {
          httpStatusCode: metadata.httpStatusCode,
          awsRequestId: metadata.requestId,
          // Cloudflare support can trace a request by this even when R2 sends no request id.
          cfRay: fields.$response?.headers?.['cf-ray'],
          errorMetadata: {
            httpStatusCode: metadata.httpStatusCode,
            requestId: metadata.requestId,
            extendedRequestId: metadata.extendedRequestId,
            cfId: metadata.cfId,
            attempts: metadata.attempts,
            totalRetryDelay: metadata.totalRetryDelay,
          },
        }
      : {}),
  };
}

/** `describeError` plus what kind of R2 failure it was and what to check. */
export function describeR2Error(error: unknown): Record<string, unknown> {
  const errorCategory = classifyR2Error(error);
  return {
    ...describeError(error),
    errorCategory,
    permanent: PERMANENT.has(errorCategory),
    diagnosis: DIAGNOSIS[errorCategory],
  };
}
