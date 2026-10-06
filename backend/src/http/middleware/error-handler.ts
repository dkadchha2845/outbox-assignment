import type { ErrorRequestHandler, Request, RequestHandler } from 'express';
import { ZodError } from 'zod';
import { databaseErrorKind } from '../../db/errors.js';
import { AppError, notFound, type ErrorCode, type ErrorDetail } from '../../lib/errors.js';
import type { ErrorEnvelope } from '../envelope.js';

/** What the client is told about a failure. */
export interface HttpFailure {
  status: number;
  code: ErrorCode;
  message: string;
  details?: ErrorDetail[];
  headers: Record<string, string>;
  /**
   * True when the failure is not one the application anticipated. These are
   * logged with their full cause; the client sees only a generic message.
   */
  unexpected: boolean;
}

const GENERIC_MESSAGE = 'Something went wrong on our side. Please try again.';

/**
 * Decides the HTTP response for any thrown value. Pure, so every branch is
 * unit-tested without a server.
 *
 * The rule throughout: a message reaches the client only if this code or an
 * AppError wrote it. Messages from libraries (Prisma, the JSON parser, Node)
 * are never forwarded, because they can contain file paths, SQL, or input.
 */
export function toHttpFailure(error: unknown): HttpFailure {
  if (error instanceof AppError) {
    const failure: HttpFailure = {
      status: error.status,
      code: error.code,
      message: error.message,
      headers: error.headers,
      unexpected: error.status >= 500,
    };
    if (error.details) failure.details = error.details;
    return failure;
  }

  if (error instanceof ZodError) {
    const details = error.issues.map((issue) => ({
      path: issue.path.join('.') || 'request',
      message: issue.message,
    }));
    return expected(422, 'VALIDATION_ERROR', 'The request is not valid.', { details });
  }

  const bodyFailure = fromBodyParser(error) ?? fromUpload(error);
  if (bodyFailure) return bodyFailure;

  switch (databaseErrorKind(error)) {
    case 'unique':
    case 'foreign-key':
      return expected(409, 'CONFLICT', 'The request conflicts with existing data.');
    case 'not-found':
      return expected(404, 'NOT_FOUND', 'Resource not found.');
    case 'unreachable':
      return {
        ...expected(503, 'SERVICE_UNAVAILABLE', 'The service is temporarily unavailable.', {
          headers: { 'Retry-After': '5' },
        }),
        // Expected in the sense that it is handled, but an operator must hear about it.
        unexpected: true,
      };
    case 'check':
    case null:
      // A CHECK violation means validation let something through: a bug.
      break;
  }

  return {
    status: 500,
    code: 'INTERNAL_ERROR',
    message: GENERIC_MESSAGE,
    headers: {},
    unexpected: true,
  };
}

function expected(
  status: number,
  code: ErrorCode,
  message: string,
  extra: { details?: ErrorDetail[]; headers?: Record<string, string> } = {},
): HttpFailure {
  const failure: HttpFailure = {
    status,
    code,
    message,
    headers: extra.headers ?? {},
    unexpected: false,
  };
  if (extra.details) failure.details = extra.details;
  return failure;
}

/** Errors raised by express.json() carry a `type` that identifies them. */
function fromBodyParser(error: unknown): HttpFailure | null {
  const type = (error as { type?: unknown } | null)?.type;
  switch (type) {
    case 'entity.parse.failed':
      return expected(400, 'BAD_REQUEST', 'The request body is not valid JSON.');
    case 'entity.too.large':
      return expected(413, 'PAYLOAD_TOO_LARGE', 'The request body is too large.');
    case 'charset.unsupported':
    case 'encoding.unsupported':
      return expected(415, 'UNSUPPORTED_MEDIA_TYPE', 'The request encoding is not supported.');
    case 'request.aborted':
    case 'request.size.invalid':
      return expected(400, 'BAD_REQUEST', 'The request body could not be read.');
    default:
      return null;
  }
}

/** Errors raised by Multer while reading a multipart upload. */
function fromUpload(error: unknown): HttpFailure | null {
  const { name, code } = (error ?? {}) as { name?: unknown; code?: unknown };
  if (name !== 'MulterError') return null;

  switch (code) {
    case 'LIMIT_FILE_SIZE':
      return expected(413, 'PAYLOAD_TOO_LARGE', 'The file is too large.');
    case 'LIMIT_FILE_COUNT':
    case 'LIMIT_UNEXPECTED_FILE':
    case 'LIMIT_FIELD_COUNT':
    case 'LIMIT_PART_COUNT':
      return expected(400, 'BAD_REQUEST', 'Upload exactly one file, in the "file" field.');
    default:
      return expected(400, 'BAD_REQUEST', 'The upload could not be read.');
  }
}

export interface ErrorHandlerOptions {
  /** Called for failures the application did not anticipate. Wire this to the logger. */
  reportUnexpected: (error: unknown, context: { req: Request; failure: HttpFailure }) => void;
}

/** Catches requests that matched no route. Mount after all routers. */
export function notFoundHandler(): RequestHandler {
  return (req, _res, next) => {
    next(notFound(`Route ${req.method} ${req.path}`));
  };
}

/** Turns any error into the JSON error envelope. Mount last. */
export function errorHandler(options: ErrorHandlerOptions): ErrorRequestHandler {
  return (error: unknown, req, res, next) => {
    // Once the response has started there is nothing consistent left to send;
    // Express closes the connection.
    if (res.headersSent) {
      next(error);
      return;
    }

    const failure = toHttpFailure(error);
    if (failure.unexpected) options.reportUnexpected(error, { req, failure });

    const body: ErrorEnvelope = {
      success: false,
      error: { code: failure.code, message: failure.message },
    };
    if (failure.details) body.error.details = failure.details;
    const requestId: unknown = res.locals.requestId;
    if (typeof requestId === 'string') body.error.requestId = requestId;

    res.status(failure.status).set(failure.headers).json(body);
  };
}
