/**
 * Errors the application raises on purpose. Anything else that reaches the HTTP
 * error handler is treated as a bug: logged in full, reported to the client as
 * a generic 500.
 */

/** Machine-readable codes returned in the error envelope. See docs/API_SPEC.md. */
export type ErrorCode =
  | 'BAD_REQUEST'
  | 'VALIDATION_ERROR'
  | 'UNAUTHENTICATED'
  | 'ORIGIN_NOT_ALLOWED'
  | 'METHOD_NOT_ALLOWED'
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'IDEMPOTENCY_KEY_REUSED'
  | 'PAYLOAD_TOO_LARGE'
  | 'UNSUPPORTED_MEDIA_TYPE'
  | 'UNSUPPORTED_FILE_TYPE'
  | 'INVALID_FILE'
  | 'INVALID_RECIPIENTS'
  | 'TOO_MANY_RECIPIENTS'
  | 'RATE_LIMITED'
  | 'OAUTH_STATE_MISMATCH'
  | 'OAUTH_FAILED'
  | 'NOT_CONFIGURED'
  | 'MAILBOX_PROVIDER_ERROR'
  | 'SLACK_NOT_CONNECTED'
  | 'SLACK_ERROR'
  | 'SEARCH_UNAVAILABLE'
  | 'QUEUE_UNAVAILABLE'
  | 'SERVICE_UNAVAILABLE'
  | 'INTERNAL_ERROR';

export interface ErrorDetail {
  /** Where the problem is, for example `body.hourlyLimit`. */
  path: string;
  message: string;
}

interface AppErrorOptions {
  details?: ErrorDetail[];
  /** Response headers to send with the error, such as Retry-After. */
  headers?: Record<string, string>;
  /** The underlying error. Logged, never sent to the client. */
  cause?: unknown;
}

export class AppError extends Error {
  readonly status: number;
  readonly code: ErrorCode;
  readonly details: ErrorDetail[] | undefined;
  readonly headers: Record<string, string>;

  /**
   * @param message Shown to the user. Must be safe to show: no internals, no secrets.
   */
  constructor(status: number, code: ErrorCode, message: string, options: AppErrorOptions = {}) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'AppError';
    this.status = status;
    this.code = code;
    this.details = options.details;
    this.headers = options.headers ?? {};
  }
}

export const badRequest = (message: string): AppError => new AppError(400, 'BAD_REQUEST', message);

export const validationError = (details: ErrorDetail[], message?: string): AppError =>
  new AppError(422, 'VALIDATION_ERROR', message ?? summarize(details), { details });

export const unauthenticated = (): AppError =>
  new AppError(401, 'UNAUTHENTICATED', 'You need to log in to do that.');

export const originNotAllowed = (): AppError =>
  new AppError(403, 'ORIGIN_NOT_ALLOWED', 'This request did not come from the dashboard.');

/**
 * Also used when a resource exists but belongs to another user, so that the
 * API never confirms the existence of something the caller may not see.
 */
export const notFound = (what = 'Resource'): AppError =>
  new AppError(404, 'NOT_FOUND', `${what} not found.`);

export const conflict = (message: string): AppError => new AppError(409, 'CONFLICT', message);

export const rateLimited = (retryAfterSeconds: number): AppError =>
  new AppError(429, 'RATE_LIMITED', 'Too many requests. Please slow down and try again shortly.', {
    headers: { 'Retry-After': String(Math.max(1, Math.ceil(retryAfterSeconds))) },
  });

export const serviceUnavailable = (
  code: Extract<ErrorCode, 'SERVICE_UNAVAILABLE' | 'SEARCH_UNAVAILABLE' | 'QUEUE_UNAVAILABLE'>,
  message: string,
  cause?: unknown,
): AppError => new AppError(503, code, message, { headers: { 'Retry-After': '5' }, cause });

function summarize(details: ErrorDetail[]): string {
  const [first] = details;
  if (!first) return 'The request is not valid.';
  const more = details.length > 1 ? ` (and ${details.length - 1} more)` : '';
  return `${first.path}: ${first.message}${more}`;
}
