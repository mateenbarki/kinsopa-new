const configuredBase = (import.meta.env.VITE_API_URL as string | undefined)?.replace(/\/+$/, '');

/**
 * In development the browser only talks to the Vite server, which proxies /api.
 * In production this is https://api.kinsopa.com.
 */
export const API_BASE = configuredBase && configuredBase.length > 0 ? configuredBase : '/api';

export class ApiClientError extends Error {
  readonly status: number;
  readonly code: string;
  readonly fields?: { field: string; message: string }[];

  constructor(
    status: number,
    code: string,
    message: string,
    fields?: { field: string; message: string }[],
  ) {
    super(message);
    this.name = 'ApiClientError';
    this.status = status;
    this.code = code;
    this.fields = fields;
  }
}

export interface RequestOptions {
  method?: 'GET' | 'POST' | 'PUT' | 'PATCH' | 'DELETE';
  body?: unknown;
  token?: string | null;
  signal?: AbortSignal;
  timeoutMs?: number;
}

/**
 * A request that never answers must not leave a screen loading forever, so every
 * call gives up after this long and reports a failure the UI can show.
 */
const DEFAULT_TIMEOUT_MS = 20_000;

export async function apiRequest<T>(path: string, options: RequestOptions = {}): Promise<T> {
  const headers: Record<string, string> = { accept: 'application/json' };
  if (options.body !== undefined) headers['content-type'] = 'application/json';
  if (options.token) headers.authorization = `Bearer ${options.token}`;

  const controller = new AbortController();
  let timedOut = false;
  const timer = setTimeout(() => {
    timedOut = true;
    controller.abort();
  }, options.timeoutMs ?? DEFAULT_TIMEOUT_MS);
  const forwardAbort = () => controller.abort();
  options.signal?.addEventListener('abort', forwardAbort);

  let response: Response;
  try {
    response = await fetch(`${API_BASE}${path}`, {
      method: options.method ?? 'GET',
      headers,
      credentials: 'omit',
      signal: controller.signal,
      ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
    });
  } catch (error) {
    if (timedOut) {
      throw new ApiClientError(
        0,
        'timeout',
        'Kinsopa took too long to answer. Check your connection and try again.',
      );
    }
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ApiClientError(
      0,
      'network_error',
      'We couldn’t connect. Check your connection and try again.',
    );
  } finally {
    clearTimeout(timer);
    options.signal?.removeEventListener('abort', forwardAbort);
  }

  if (response.status === 204) return undefined as T;

  const text = await response.text();
  const payload = text ? safeJson(text) : null;

  // A static host answers unknown paths with its own index.html, so a wrong API
  // base URL arrives as a successful HTML page. Reading that as JSON is what left
  // the app waiting forever on data that was never going to arrive.
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('json')) {
    throw new ApiClientError(
      0,
      'invalid_response',
      'Kinsopa couldn’t reach its API. Refresh the page, and if it keeps happening please email hello@kinsopa.com.',
    );
  }

  if (!response.ok) {
    const error = payload as
      | { error?: { code?: string; message?: string; fields?: { field: string; message: string }[] } }
      | null;
    throw new ApiClientError(
      response.status,
      error?.error?.code ?? 'request_failed',
      error?.error?.message ?? 'Something went wrong. Try again.',
      error?.error?.fields,
    );
  }

  return payload as T;
}

function safeJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
