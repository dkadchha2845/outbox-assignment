import express, { type Express } from 'express';
import type { ErrorEnvelope } from './envelope.js';
import { healthRouter } from './routes/health.js';

/**
 * Builds the Express application without starting a server, so tests can drive
 * it in-process and `server.ts` decides when and where to listen.
 */
export function createApp(): Express {
  const app = express();

  app.disable('x-powered-by');
  app.use(express.json({ limit: '1mb' }));

  app.use(healthRouter());

  app.use((req, res) => {
    const body: ErrorEnvelope = {
      success: false,
      error: { code: 'NOT_FOUND', message: `No route for ${req.method} ${req.path}` },
    };
    res.status(404).json(body);
  });

  return app;
}
