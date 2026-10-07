import { Router } from 'express';
import type { Database } from '../../db/client.js';
import { AppError } from '../../lib/errors.js';
import { withTimeout } from '../../lib/timeout.js';
import type { SearchClient } from '../../modules/search/client.js';
import type { RedisClient } from '../../redis/client.js';
import { sendSuccess } from '../envelope.js';

export interface HealthDependencies {
  db: Database;
  redis: RedisClient;
  /** Reported, but never a reason to be not ready: only search depends on it. */
  search: SearchClient;
}

const CHECK_TIMEOUT_MS = 2000;

type CheckResult = 'up' | 'down';

async function check(label: string, probe: () => Promise<unknown>): Promise<CheckResult> {
  try {
    await withTimeout(probe(), CHECK_TIMEOUT_MS, label);
    return 'up';
  } catch {
    // Why it is down goes to the logs through the client's own error events.
    // The response says only that it is.
    return 'down';
  }
}

export function healthRouter(deps: HealthDependencies): Router {
  const router = Router();

  /**
   * Liveness: answers as long as the process can serve HTTP. It checks no
   * dependencies on purpose, so an orchestrator does not restart the API
   * because a database is briefly unreachable.
   */
  router.get('/health', (_req, res) => {
    sendSuccess(res, { status: 'ok', uptimeSeconds: Math.round(process.uptime()) });
  });

  /**
   * Readiness: can this instance do useful work right now? It needs PostgreSQL
   * (all data) and Redis (sessions and queues). A load balancer should stop
   * routing to an instance that answers 503 here.
   *
   * Elasticsearch is reported and not required. Without it, search answers
   * 503 and everything else works; taking the whole API out of rotation for
   * that would turn a partial outage into a total one.
   */
  router.get('/ready', async (_req, res) => {
    const [database, redis, elasticsearch] = await Promise.all([
      check('database', () => deps.db.$queryRaw`SELECT 1`),
      check('redis', () => deps.redis.ping()),
      check('elasticsearch', () => deps.search.ping({}, { requestTimeout: CHECK_TIMEOUT_MS })),
    ]);
    const required = { database, redis };
    const checks = { ...required, elasticsearch };

    const down = Object.entries(required).filter(([, state]) => state === 'down');
    if (down.length > 0) {
      throw new AppError(503, 'SERVICE_UNAVAILABLE', 'The service is not ready.', {
        details: down.map(([name]) => ({ path: name, message: 'down' })),
        headers: { 'Retry-After': '5' },
      });
    }

    sendSuccess(res, { status: 'ready', checks });
  });

  return router;
}
