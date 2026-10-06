import express, { type Express } from 'express';
import type { Config } from '../config/index.js';
import {
  errorHandler,
  notFoundHandler,
  type ErrorHandlerOptions,
} from './middleware/error-handler.js';
import { healthRouter } from './routes/health.js';

/** Everything the HTTP layer needs from the outside. Tests pass their own. */
export interface AppDependencies {
  config: Config;
  /** Receives failures nobody anticipated. Replaced by the logger in Task 3.6. */
  reportUnexpectedError: ErrorHandlerOptions['reportUnexpected'];
}

/**
 * Builds the Express application without starting a server, so tests can drive
 * it in-process and `server.ts` decides when and where to listen.
 */
export function createApp(deps: AppDependencies): Express {
  const { config } = deps;
  const app = express();

  app.disable('x-powered-by');
  app.use(express.json({ limit: config.http.jsonBodyLimit }));

  app.use(healthRouter());

  // Order matters: the 404 comes after every router, the error handler after everything.
  app.use(notFoundHandler());
  app.use(errorHandler({ reportUnexpected: deps.reportUnexpectedError }));

  return app;
}
