import { readFile } from 'node:fs/promises';

/**
 * HTTP plumbing shared by the platform adapters.
 *
 * Two rules shape this file:
 *
 * 1. **A token never appears in a log line, a message or an error.** Requests
 *    carry it, nothing else does, and provider messages are scrubbed of
 *    anything that looks like a credential before they are returned.
 * 2. **A missing response is not a failure.** `unknown` marks the case where the
 *    request may have reached the provider but we never read an answer — the
 *    engine turns that into "processing" for a publish call so a post is never
 *    sent twice, and into a retryable failure everywhere else.
 */

export type HttpMethod = 'GET' | 'POST' | 'PUT' | 'DELETE';
export type FormValue = string | number | boolean | null | undefined;
/** Anything `fetch` accepts as a request body. */
export type RequestBody = string | Uint8Array | Blob | FormData;

export interface ProviderError {
  /** The provider's own code, as a string so Meta's numbers and TikTok's names share a shape. */
  code: string;
  /** Meta's `error_subcode`, when it sends one. */
  subcode: string | null;
  /** Already scrubbed; safe to show a user. */
  message: string;
  /** Meta's `fbtrace_id` or TikTok's `log_id`: what their support asks for. */
  traceId: string | null;
}

export interface ProviderResult {
  ok: boolean;
  /** Null when no response was read at all. */
  status: number | null;
  /** The parsed JSON body, whole: TikTok wraps its payload in `data`. */
  data: Record<string, unknown> | null;
  error: ProviderError | null;
  /** True when the request may have reached the provider but nothing was read back. */
  unknown: boolean;
}

export type ErrorStyle = 'graph' | 'tiktok';
export type TokenPlacement = 'query' | 'bearer' | 'form' | 'none';

export interface ProviderRequestInput {
  url: string;
  method?: HttpMethod;
  /** Never logged. Placed according to `tokenIn`. */
  token?: string;
  tokenIn?: TokenPlacement;
  form?: Record<string, FormValue>;
  /** JSON body for TikTok and other JSON APIs. */
  json?: unknown;
  query?: Record<string, FormValue>;
  headers?: Record<string, string>;
  /** Overrides the encoded body entirely (multipart, raw bytes). */
  body?: RequestBody;
  timeoutMs?: number;
  errorStyle?: ErrorStyle;
}

const DEFAULT_TIMEOUT_MS = 30_000;

/** Graph codes that mean "try again": rate limits, transient platform trouble. */
const RETRYABLE_GRAPH_CODES = new Set(['1', '2', '4', '17', '32', '341', '613']);
/** TikTok codes that are worth another attempt. */
const RETRYABLE_TIKTOK_CODES = new Set([
  'rate_limit_exceeded',
  'internal_error',
  'server_error',
  'service_unavailable',
]);

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Removes anything credential-shaped from provider text. Meta echoes request
 * parameters back in some errors, and a failed fetch can quote the URL it was
 * given.
 */
export function scrub(text: string): string {
  return text.replace(
    /(access_token|refresh_token|client_secret|client_key|code_verifier|code)=[^&\s"']+/g,
    '$1=[redacted]',
  );
}

function appendParams(url: string, params: Record<string, FormValue>): string {
  const search = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value === undefined || value === null) continue;
    search.append(key, String(value));
  }
  const query = search.toString();
  if (!query) return url;
  return `${url}${url.includes('?') ? '&' : '?'}${query}`;
}

function parseErrorBody(
  body: unknown,
  style: ErrorStyle,
  status: number | null,
): ProviderError | null {
  const error =
    body && typeof body === 'object' && 'error' in body
      ? (body as { error?: unknown }).error
      : undefined;

  if (error && typeof error === 'object') {
    const fields = error as Record<string, unknown>;
    const code = fields.code;
    const message = typeof fields.message === 'string' ? fields.message : '';
    const subcode = fields.error_subcode ?? fields.subcode;

    // TikTok answers HTTP 200 with `error.code === 'ok'` on success.
    const failed =
      style === 'tiktok' ? typeof code === 'string' && code !== 'ok' : code !== undefined;
    if (!failed) return null;

    return {
      code: code === undefined || code === null ? 'provider_error' : String(code),
      subcode: subcode === undefined || subcode === null ? null : String(subcode),
      message: scrub(message) || 'The platform rejected this request.',
      traceId: asString(fields.fbtrace_id) ?? asString(fields.log_id),
    };
  }

  // A non-JSON body with a failing status is still a failure.
  if (status !== null && (status < 200 || status >= 300)) {
    return {
      code: `http_${status}`,
      subcode: null,
      message: 'The platform rejected this request.',
      traceId: null,
    };
  }

  return null;
}

async function readBody(response: Response): Promise<Record<string, unknown> | null> {
  const text = await response.text().catch(() => '');
  if (!text) return null;
  try {
    const parsed = JSON.parse(text) as unknown;
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/**
 * One provider request, with Meta's and TikTok's error envelopes both reduced to
 * `{ code, subcode, message }`. Never throws for a provider or network failure.
 */
export async function providerRequest(input: ProviderRequestInput): Promise<ProviderResult> {
  const style: ErrorStyle = input.errorStyle ?? 'graph';
  const method: HttpMethod = input.method ?? 'POST';
  const tokenIn: TokenPlacement = input.tokenIn ?? 'none';

  const headers: Record<string, string> = { accept: 'application/json', ...input.headers };
  let url = input.query ? appendParams(input.url, input.query) : input.url;
  let body: RequestBody | undefined = input.body;

  if (input.token && tokenIn === 'bearer') headers.authorization = `Bearer ${input.token}`;
  if (input.token && tokenIn === 'query') url = appendParams(url, { access_token: input.token });

  const form: Record<string, FormValue> = { ...(input.form ?? {}) };
  if (input.token && tokenIn === 'form') form.access_token = input.token;

  if (body === undefined && input.json !== undefined) {
    headers['content-type'] = 'application/json';
    body = JSON.stringify(input.json);
  } else if (body === undefined && Object.keys(form).length > 0) {
    const encoded = new URLSearchParams();
    for (const [key, value] of Object.entries(form)) {
      if (value === undefined || value === null) continue;
      encoded.append(key, String(value));
    }
    headers['content-type'] = 'application/x-www-form-urlencoded';
    body = encoded.toString();
  }

  let response: Response;
  try {
    response = await fetch(url, {
      method,
      headers,
      ...(body === undefined ? {} : { body }),
      signal: AbortSignal.timeout(input.timeoutMs ?? DEFAULT_TIMEOUT_MS),
    });
  } catch {
    // Timeout, DNS, connection reset, TLS: we do not know whether the provider
    // saw the request, and the message is never echoed (it can quote the URL).
    return {
      ok: false,
      status: null,
      data: null,
      error: {
        code: 'network_error',
        subcode: null,
        message: 'The platform did not respond. Check the connection and try again.',
        traceId: null,
      },
      unknown: true,
    };
  }

  const data = await readBody(response);
  const error = parseErrorBody(data, style, response.status);

  return {
    ok: response.ok && error === null,
    status: response.status,
    data,
    error,
    unknown: false,
  };
}

/** A Graph API call. Form-encoded by default, which is what Meta documents. */
export function graphRequest(input: Omit<ProviderRequestInput, 'errorStyle'>): Promise<ProviderResult> {
  return providerRequest({ ...input, errorStyle: 'graph' });
}

/** A TikTok Content Posting API call: JSON in, JSON out, `error.code === 'ok'` on success. */
export function tiktokRequest(
  input: Omit<ProviderRequestInput, 'errorStyle'>,
): Promise<ProviderResult> {
  return providerRequest({ ...input, errorStyle: 'tiktok', tokenIn: input.tokenIn ?? 'bearer' });
}

/** Sends raw bytes to a provider-issued upload URL (Facebook reels, TikTok chunks). */
export async function uploadBody(input: {
  url: string;
  /** The platforms differ: Facebook documents POST, TikTok PUT. */
  method: 'PUT' | 'POST';
  headers?: Record<string, string>;
  body: RequestBody;
  timeoutMs?: number;
  errorStyle?: ErrorStyle;
}): Promise<ProviderResult> {
  return providerRequest({
    url: input.url,
    method: input.method,
    headers: input.headers,
    body: input.body,
    timeoutMs: input.timeoutMs ?? 5 * 60_000,
    errorStyle: input.errorStyle ?? 'graph',
  });
}

/** True when the failure is clearly temporary and a later attempt may work. */
export function isRetryable(result: ProviderResult): boolean {
  if (result.ok) return false;
  if (result.status === null) return true;
  if (result.status === 429 || result.status >= 500) return true;
  const code = result.error?.code;
  if (!code) return false;
  return RETRYABLE_GRAPH_CODES.has(code) || RETRYABLE_TIKTOK_CODES.has(code);
}

/** A file on disk as a Blob, streamed by the platform's own file handle. */
export async function fileBlob(path: string, mime: string): Promise<Blob> {
  // `openAsBlob` streams from the file handle; it is newer than the bundled
  // types, so it is reached through a narrow cast.
  const nodeFs = (await import('node:fs')) as unknown as {
    openAsBlob?: (path: string, options?: { type?: string }) => Promise<Blob>;
  };
  if (typeof nodeFs.openAsBlob === 'function') {
    return nodeFs.openAsBlob(path, { type: mime });
  }
  // Older runtimes: buffer the file. Only reached for small files in practice.
  return new Blob([await readFile(path)], { type: mime });
}

/** Reads a Graph response's `data` array, as both Graph edges and TikTok use. */
export function dataArray(data: Record<string, unknown> | null): Record<string, unknown>[] {
  const value = data?.data;
  return Array.isArray(value) ? (value as Record<string, unknown>[]) : [];
}

/** Reads the object inside a Graph or TikTok response, tolerating a flat body. */
export function dataObject(data: Record<string, unknown> | null): Record<string, unknown> {
  if (!data) return {};
  const inner = data.data;
  if (inner && typeof inner === 'object' && !Array.isArray(inner)) {
    return inner as Record<string, unknown>;
  }
  return data;
}

export function asString(value: unknown): string | null {
  if (typeof value === 'string' && value.length > 0) return value;
  if (typeof value === 'number') return String(value);
  return null;
}

export function asNumber(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && !Number.isNaN(Number(value))) {
    return Number(value);
  }
  return null;
}

export function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}
