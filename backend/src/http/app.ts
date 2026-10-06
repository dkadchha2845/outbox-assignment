import express, { type Express } from 'express';
import type { Config } from '../config/index.js';
import type { Database } from '../db/client.js';
import type { RedisClient } from '../redis/client.js';
import {
  errorHandler,
  notFoundHandler,
  type ErrorHandlerOptions,
} from './middleware/error-handler.js';
import { originCheck } from './middleware/origin-check.js';
import { createRateLimiters } from './middleware/rate-limit.js';
import { corsPolicy, noStore, securityHeaders } from './middleware/security.js';
import { healthRouter } from './routes/health.js';

/** Everything the HTTP layer needs from the outside. Tests pass their own. */
export interface AppDependencies {
  config: Config;
  db: Database;
  redis: RedisClient;
  /** Receives failures nobody anticipated. Replaced by the logger in Task 3.6. */
  reportUnexpectedError: ErrorHandlerOptions['reportUnexpected'];
  /** Receives failures of supporting infrastructure that a request survived. */
  reportInfrastructureError: (error: unknown) => void;
}

/**
 * Builds the Express application without starting a server, so tests can drive
 * it in-process and `server.ts` decides when and where to listen.
 *
 * The order of middleware below is deliberate and is part of the security
 * design; each step is commented with why it sits where it does.
 */
export function createApp(deps: AppDependencies): Express {
  const { config } = deps;
  const app = express();
  const limiters = createRateLimiters({
    config,
    redis: deps.redis,
    onStoreError: deps.reportInfrastructureError,
  });

  app.disable('x-powered-by');
  app.set('trust proxy', config.http.trustProxy);

  // Headers first, so that every response carries them, errors included.
  app.use(securityHeaders());

  // Probes come from infrastructure, not browsers: no CORS, no limits, no cookies.
  app.use(healthRouter({ db: deps.db, redis: deps.redis }));

  app.use(corsPolicy(config));
  app.use(noStore());

  // Cheap rejections before any expensive work: limits, then the origin of
  // writes, and only then is a request body read and parsed.
  app.use(limiters.general);
  app.use('/auth', limiters.auth);
  app.use(originCheck(config));
  app.use(express.json({ limit: config.http.jsonBodyLimit }));

  // The 404 comes after every router, the error handler after everything.
  app.use(notFoundHandler());
  app.use(errorHandler({ reportUnexpected: deps.reportUnexpectedError }));

  return app;
}
