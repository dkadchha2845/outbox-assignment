import type { Request, RequestHandler } from 'express';
import type { AppLogger } from '../../lib/logger.js';
import { requestIdOf } from './request-id.js';

/**
 * The path of a request without its query string. Query strings are not
 * logged: on the OAuth callbacks they carry the authorization code and state.
 */
export function pathOf(req: Request): string {
  const [path] = req.originalUrl.split('?');
  return path ?? req.originalUrl;
}

/**
 * Writes one line per request when its response finishes: method, path,
 * status, and duration. Headers and bodies are never logged.
 *
 * The level follows the outcome, so errors can be filtered without parsing:
 * 5xx is `error`, 4xx is `warn`, everything else is `info`.
 */
export function requestLogger(logger: AppLogger): RequestHandler {
  return (req, res, next) => {
    const startedAt = process.hrtime.bigint();
    let logged = false;

    const write = (aborted: boolean): void => {
      if (logged) return;
      logged = true;

      const durationMs = Number((process.hrtime.bigint() - startedAt) / 1_000_000n);
      const fields = {
        event: 'HTTP_REQUEST' as const,
        requestId: requestIdOf(res),
        method: req.method,
        path: pathOf(req),
        status: res.statusCode,
        durationMs,
        ...(aborted ? { aborted: true } : {}),
      };

      if (res.statusCode >= 500) logger.error(fields);
      else if (res.statusCode >= 400 || aborted) logger.warn(fields);
      else logger.info(fields);
    };

    res.once('finish', () => write(false));
    // "close" without "finish" means the client went away before the response was sent.
    res.once('close', () => write(!res.writableFinished));

    next();
  };
}
