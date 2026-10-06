import { randomUUID } from 'node:crypto';
import type { RequestHandler, Response } from 'express';

const HEADER = 'X-Request-Id';

/**
 * Gives every request an ID, returns it in a response header, and makes it
 * available to the request logger and the error envelope. A user who reports
 * "I got an error" can quote the ID and the matching log lines can be found.
 *
 * The ID is always generated here. An ID supplied by the client is ignored:
 * accepting one would let a caller forge log entries or collide with another
 * request's ID.
 */
export function requestId(): RequestHandler {
  return (_req, res, next) => {
    const id = randomUUID();
    res.locals.requestId = id;
    res.set(HEADER, id);
    next();
  };
}

export function requestIdOf(res: Response): string | undefined {
  const id: unknown = res.locals.requestId;
  return typeof id === 'string' ? id : undefined;
}
