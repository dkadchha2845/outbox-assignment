import type { ErrorDetail, ErrorEnvelope, PaginationMeta, SuccessEnvelope } from '../types/api';

/**
 * The one way this application calls the backend.
 *
 *   const user = await api.get<User>('/api/auth/me');
 *
 * A call resolves with the `data` of the response envelope, or rejects with
 * an `ApiError`. There is no third outcome: a network failure, a timeout at a
 * proxy, and a response that is not the JSON it should be all become an
 * `ApiError` too, so callers handle one kind of failure.
 *
 * Every request carries the session cookie. Nothing else identifies the
 * user: there is no token in this application's memory or storage.
 */

/** Codes made up here, for failures that never reached the API or did not come from it. */
export type ClientErrorCode = 'NETWORK_ERROR' | 'BAD_RESPONSE';

export class ApiError extends Error {
  /** The HTTP status, or 0 if no response arrived. */
  readonly status: number;
  /** The API's machine-readable code (`VALIDATION_ERROR`, `RATE_LIMITED`, ...), or a `ClientErrorCode`. */
  readonly code: string;
  /** What is wrong with each field, when the API says. */
  readonly details: ErrorDetail[];
  /** The server's ID for the request. Worth showing: it finds the request in the logs. */
  readonly requestId: string | null;
  /** Seconds the server asked the client to wait, from `Retry-After`. */
  readonly retryAfterSeconds: number | null;

  constructor(init: {
    status: number;
    code: string;
    message: string;
    details?: ErrorDetail[] | undefined;
    requestId?: string | null | undefined;
    retryAfterSeconds?: number | null | undefined;
  }) {
    super(init.message);
    this.name = 'ApiError';
    this.status = init.status;
    this.code = init.code;
    this.details = init.details ?? [];
    this.requestId = init.requestId ?? null;
    this.retryAfterSeconds = init.retryAfterSeconds ?? null;
  }

  /** The session is missing or over. */
  get isUnauthenticated(): boolean {
    return this.status === 401;
  }

  /** Trying the same request again later could work. */
  get isRetryable(): boolean {
    return this.status === 0 || this.status === 429 || this.status >= 500;
  }

  /** The message for one field, such as `body.hourlyLimit`. */
  detailFor(path: string): string | undefined {
    return this.details.find((detail) => detail.path === path)?.message;
  }
}

// --- "You are signed out", said once, to whoever is listening -----------------

type UnauthorizedListener = () => void;
const unauthorizedListeners = new Set<UnauthorizedListener>();

/**
 * Calls `listener` whenever any request is answered 401. The application
 * listens in one place (app/providers.tsx) and signs the user out there, so
 * that no screen has to handle an expired session by itself.
 *
 * @returns A function that stops listening.
 */
export function onUnauthorized(listener: UnauthorizedListener): () => void {
  unauthorizedListeners.add(listener);
  return () => {
    unauthorizedListeners.delete(listener);
  };
}

// --- Requests ---------------------------------------------------------------------

export type QueryParams = Record<string, string | number | boolean | null | undefined>;

export interface RequestOptions {
  query?: QueryParams | undefined;
  /** Extra headers, for example `Idempotency-Key`. */
  headers?: Record<string, string> | undefined;
  /** Cancels the request. TanStack Query passes one to every query. */
  signal?: AbortSignal | undefined;
}

/**
 * Where the API is. Empty in development and in a same-origin deployment,
 * where `/api` is this origin (see vite.config.ts); set at build time for a
 * deployment that serves the API from another origin.
 */
export const API_BASE_URL: string = (import.meta.env.VITE_API_BASE_URL as string | undefined) ?? '';

function urlFor(path: string, query?: QueryParams): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries(query ?? {})) {
    // A parameter with no value is left out, not sent as "undefined".
    if (value !== undefined && value !== null && value !== '') params.set(key, String(value));
  }
  const search = params.toString();
  return `${API_BASE_URL}${path}${search ? `?${search}` : ''}`;
}

const isEnvelope = (body: unknown): body is SuccessEnvelope<unknown> | ErrorEnvelope =>
  typeof body === 'object' &&
  body !== null &&
  typeof (body as { success?: unknown }).success === 'boolean';

async function request<T>(
  method: 'GET' | 'POST' | 'PATCH' | 'DELETE',
  path: string,
  body: unknown,
  options: RequestOptions,
): Promise<{ data: T; meta: PaginationMeta | undefined }> {
  const isForm = body instanceof FormData;

  let response: Response;
  try {
    response = await fetch(urlFor(path, options.query), {
      method,
      // The session cookie, also when the API is on another origin.
      credentials: 'include',
      headers: {
        Accept: 'application/json',
        // For a form, the browser writes the content type, with its boundary.
        ...(body === undefined || isForm ? {} : { 'Content-Type': 'application/json' }),
        ...options.headers,
      },
      ...(body === undefined ? {} : { body: isForm ? body : JSON.stringify(body) }),
      ...(options.signal ? { signal: options.signal } : {}),
    });
  } catch (error) {
    // A request that was cancelled on purpose stays cancelled: it is not a failure.
    if (error instanceof DOMException && error.name === 'AbortError') throw error;
    throw new ApiError({
      status: 0,
      code: 'NETWORK_ERROR',
      message: 'Could not reach the server. Check your connection and try again.',
    });
  }

  if (response.status === 401) unauthorizedListeners.forEach((listener) => listener());

  const requestId = response.headers.get('X-Request-Id');
  const retryAfter = Number(response.headers.get('Retry-After'));
  const retryAfterSeconds = Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter : null;

  // 204: done, and nothing to say about it.
  if (response.status === 204) return { data: undefined as T, meta: undefined };

  let parsed: unknown;
  try {
    parsed = await response.json();
  } catch {
    parsed = undefined;
  }

  if (isEnvelope(parsed)) {
    if (parsed.success && response.ok) return { data: parsed.data as T, meta: parsed.meta };
    if (!parsed.success) {
      throw new ApiError({
        status: response.status,
        code: parsed.error.code,
        message: parsed.error.message,
        details: parsed.error.details,
        requestId: parsed.error.requestId ?? requestId,
        retryAfterSeconds,
      });
    }
  }

  // Not our API's answer: a proxy's error page, a gateway timeout, a body cut short.
  throw new ApiError({
    status: response.status,
    code: 'BAD_RESPONSE',
    message:
      response.status >= 500 || response.ok
        ? 'The server gave an answer that could not be read. Please try again in a moment.'
        : `The request failed (${response.status}).`,
    requestId,
    retryAfterSeconds,
  });
}

export const api = {
  async get<T>(path: string, options: RequestOptions = {}): Promise<T> {
    return (await request<T>('GET', path, undefined, options)).data;
  },
  /** For list endpoints: the items, and the pagination that came with them. */
  async getPage<T>(
    path: string,
    options: RequestOptions = {},
  ): Promise<{ items: T[]; meta: PaginationMeta }> {
    const { data, meta } = await request<T[]>('GET', path, undefined, options);
    return {
      items: data,
      meta: meta ?? { page: 1, pageSize: data.length, total: data.length, totalPages: 1 },
    };
  },
  async post<T>(path: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
    return (await request<T>('POST', path, body, options)).data;
  },
  async patch<T>(path: string, body?: unknown, options: RequestOptions = {}): Promise<T> {
    return (await request<T>('PATCH', path, body, options)).data;
  },
  async delete<T>(path: string, options: RequestOptions = {}): Promise<T> {
    return (await request<T>('DELETE', path, undefined, options)).data;
  },
};
