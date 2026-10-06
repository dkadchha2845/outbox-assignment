import cors from 'cors';
import type { RequestHandler } from 'express';
import helmet from 'helmet';
import type { Config } from '../../config/index.js';

/**
 * Standard response headers: no MIME sniffing, no framing, HSTS, a restrictive
 * Content-Security-Policy, and no Referer leakage. The API serves JSON only,
 * so Helmet's defaults are appropriate as they are.
 */
export function securityHeaders(): RequestHandler {
  return helmet();
}

/**
 * Cross-origin access is granted to exactly one origin, the dashboard, and to
 * no other. The header always names that origin and never echoes the caller's,
 * so a page on any other site cannot read a response.
 */
export function corsPolicy(config: Config): RequestHandler {
  return cors({
    origin: config.http.frontendOrigin,
    credentials: true,
    methods: ['GET', 'POST', 'PATCH', 'DELETE'],
    allowedHeaders: ['Content-Type', 'Idempotency-Key'],
    exposedHeaders: ['X-Request-Id', 'Retry-After', 'RateLimit', 'RateLimit-Policy'],
    maxAge: 600,
  });
}

/**
 * API responses describe one user's data and must not be stored by a browser
 * or an intermediary cache.
 */
export function noStore(): RequestHandler {
  return (_req, res, next) => {
    res.set('Cache-Control', 'no-store');
    next();
  };
}
