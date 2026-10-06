import { Router } from 'express';
import { sendSuccess } from '../envelope.js';

/**
 * Liveness: answers as long as the process can serve HTTP. It checks no
 * dependencies on purpose, so an orchestrator does not restart the API because
 * a database is briefly unreachable. Dependency checks belong to /ready.
 */
export function healthRouter(): Router {
  const router = Router();

  router.get('/health', (_req, res) => {
    sendSuccess(res, { status: 'ok', uptimeSeconds: Math.round(process.uptime()) });
  });

  return router;
}
