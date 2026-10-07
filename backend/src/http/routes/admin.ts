import { createBullBoard } from '@bull-board/api';
import { BullMQAdapter } from '@bull-board/api/bullMQAdapter';
import { ExpressAdapter } from '@bull-board/express';
import { Router, type RequestHandler } from 'express';
import { AppError, originNotAllowed } from '../../lib/errors.js';
import type { AppLogger } from '../../lib/logger.js';
import { queuesOf, type QueueSet } from '../../queues/queue-set.js';
import { basicAuth, type BasicCredentials } from '../middleware/basic-auth.js';
import { noStore } from '../middleware/security.js';

/** Where the queue dashboard is served. See docs/QUEUE_DESIGN.md, section 11. */
export const ADMIN_QUEUES_PATH = '/admin/queues';

const READS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Refuses a write that did not come from the dashboard's own page.
 *
 * A browser that has been given Basic credentials for this site attaches them
 * to every request to it, including one made by a page on some other site. So
 * the password alone does not stop another site from, say, emptying a queue
 * through a signed-in operator's browser. What does is that a browser also
 * says where a write came from, and a page cannot change that.
 */
function sameOriginWrites(): RequestHandler {
  return (req, _res, next) => {
    if (READS.has(req.method)) {
      next();
      return;
    }
    const origin = req.get('origin');
    const site = req.get('sec-fetch-site');
    const hostOfOrigin = origin && URL.canParse(origin) ? new URL(origin).host : null;

    const fromElsewhere =
      (origin !== undefined && hostOfOrigin !== req.get('host')) ||
      (site !== undefined && site !== 'same-origin' && site !== 'none');
    next(fromElsewhere ? originNotAllowed() : undefined);
  };
}

/** In production the dashboard is for looking. */
function readsOnly(): RequestHandler {
  return (req, _res, next) => {
    next(
      READS.has(req.method)
        ? undefined
        : new AppError(405, 'METHOD_NOT_ALLOWED', 'The queue dashboard is read-only here.', {
            headers: { Allow: 'GET, HEAD' },
          }),
    );
  };
}

/**
 * Bull Board: every queue, with its waiting, delayed, active, completed and
 * failed jobs.
 *
 * It shows nothing private by design, not by filtering: a job holds IDs and
 * nothing else, and a failed search job stores a description of its failure,
 * not the failure (see docs/QUEUE_DESIGN.md).
 *
 * This router is only ever mounted with credentials. There is no way to
 * construct it without them.
 */
export function adminRouter(deps: {
  queues: QueueSet;
  credentials: BasicCredentials;
  /** No retrying, removing, or pausing. */
  readOnly: boolean;
  /** Counts failed attempts per address, so that the password cannot be guessed at speed. */
  limiter: RequestHandler;
  logger: AppLogger;
}): Router {
  const serverAdapter = new ExpressAdapter();
  serverAdapter.setBasePath(ADMIN_QUEUES_PATH);

  createBullBoard({
    queues: queuesOf(deps.queues).map(
      (queue) => new BullMQAdapter(queue, { readOnlyMode: deps.readOnly }),
    ),
    serverAdapter,
    options: { uiConfig: { boardTitle: 'ReachInbox queues' } },
  });

  const router = Router();
  router.use(
    ADMIN_QUEUES_PATH,
    deps.limiter,
    basicAuth(deps.credentials, {
      realm: 'ReachInbox queues',
      onRejected: (req) => {
        deps.logger.warn({ event: 'ADMIN_AUTH_FAILED', ip: req.ip });
      },
    }),
    sameOriginWrites(),
    ...(deps.readOnly ? [readsOnly()] : []),
    // Somebody retried, removed, or paused something: worth a line.
    ((req, _res, next) => {
      if (!READS.has(req.method)) {
        deps.logger.info({ event: 'ADMIN_QUEUE_ACTION', method: req.method, path: req.path });
      }
      next();
    }) satisfies RequestHandler,
    noStore(),
    serverAdapter.getRouter() as RequestHandler,
  );
  return router;
}
