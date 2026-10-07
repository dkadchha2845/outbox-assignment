import type { Request, RequestHandler } from 'express';
import { AppError } from '../../lib/errors.js';
import { constantTimeEqual } from '../../lib/secure-compare.js';

/**
 * HTTP Basic authentication (RFC 7617) against one configured user.
 *
 * Used for the queue dashboard, which is a third-party page that knows nothing
 * of this application's sessions. Basic credentials travel with every request
 * and are only as private as the connection, so in production this must be
 * behind HTTPS like everything else.
 */
export interface BasicCredentials {
  user: string;
  password: string;
}

/** The user and password from an `Authorization: Basic ...` header, or null. */
export function parseBasicAuthorization(header: string | undefined): BasicCredentials | null {
  if (!header) return null;
  const match = /^basic +([A-Za-z0-9+/=]+)$/i.exec(header.trim());
  if (!match?.[1]) return null;
  const decoded = Buffer.from(match[1], 'base64').toString('utf8');
  // The user cannot contain a colon; the password may.
  const colon = decoded.indexOf(':');
  if (colon === -1) return null;
  return { user: decoded.slice(0, colon), password: decoded.slice(colon + 1) };
}

export function basicAuth(
  expected: BasicCredentials,
  options: {
    /** Shown by the browser in its password prompt. Letters, digits and spaces. */
    realm: string;
    /** Told when a request arrives with credentials that are wrong. */
    onRejected?: (req: Request) => void;
  },
): RequestHandler {
  const challenge = `Basic realm="${options.realm.replace(/[^\w ]/g, '')}", charset="UTF-8"`;

  return (req, _res, next) => {
    const given = parseBasicAuthorization(req.get('authorization'));

    // Both halves are always compared, and each in constant time, so the time
    // taken says nothing about which half was wrong or how nearly right it was.
    const userMatches = constantTimeEqual(given?.user ?? '', expected.user);
    const passwordMatches = constantTimeEqual(given?.password ?? '', expected.password);

    if (given && userMatches && passwordMatches) {
      next();
      return;
    }
    // A request with no credentials is the browser's first, before it asks.
    if (given) options.onRejected?.(req);
    next(
      new AppError(401, 'UNAUTHENTICATED', 'Authentication is required.', {
        headers: { 'WWW-Authenticate': challenge },
      }),
    );
  };
}
