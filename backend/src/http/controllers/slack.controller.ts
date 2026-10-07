import type { Request, Response } from 'express';
import type { Config } from '../../config/index.js';
import type { AppLogger } from '../../lib/logger.js';
import {
  SLACK_SERVER_ERROR,
  SlackConnectError,
  type SlackService,
} from '../../modules/slack/slack.service.js';
import { sendSuccess } from '../envelope.js';
import { currentUser } from '../middleware/require-auth.js';
import { validated } from '../middleware/validate.js';

/** A query parameter as a single string, or undefined if absent or repeated. */
function queryString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/**
 * Slack: connecting, and the state of the connection.
 *
 * `connect` and `callback` are reached by the browser navigating, not by the
 * dashboard's JavaScript, so they answer with redirects: to Slack, or back to
 * the dashboard with the outcome in the query string. The targets are fixed;
 * no part of them comes from the request, so these endpoints cannot be used
 * to send a user to another site.
 */
export function createSlackController(deps: {
  config: Config;
  slack: SlackService;
  logger: AppLogger;
}) {
  const { config, slack, logger } = deps;
  const dashboard = (outcome: string): string => `${config.http.frontendOrigin}/?slack=${outcome}`;

  const refuse = (res: Response, error: unknown): void => {
    if (error instanceof SlackConnectError) {
      logger.warn({ event: 'SLACK_CONNECT_REFUSED', reason: error.reason, detail: error.detail });
      res.redirect(dashboard(`error&reason=${error.reason}`));
      return;
    }
    // Anything else is ours: a dependency down, or a bug. The user gets a
    // generic code; the cause goes to the log.
    logger.error({ event: 'UNEXPECTED_ERROR', err: error, path: res.req.path });
    res.redirect(dashboard(`error&reason=${SLACK_SERVER_ERROR}`));
  };

  return {
    /** GET /api/slack/status */
    status: validated({}, async (_input, req, res) => {
      sendSuccess(res, await slack.status(currentUser(req).id));
    }),

    /**
     * POST /api/slack/disconnect
     *
     * 204 whether or not there was a connection: the caller wanted none, and
     * now there is none.
     */
    disconnect: validated({}, async (_input, req, res) => {
      await slack.disconnect(currentUser(req).id, { ip: req.ip ?? null });
      res.status(204).end();
    }),

    /** POST /api/slack/test */
    test: validated({}, async (_input, req, res) => {
      await slack.sendTest(currentUser(req).id);
      sendSuccess(res, { sent: true });
    }),

    /** GET /api/slack/connect */
    connect: async (req: Request, res: Response): Promise<void> => {
      try {
        res.redirect(await slack.beginConnect(currentUser(req).id));
      } catch (error) {
        refuse(res, error);
      }
    },

    /**
     * GET /api/slack/callback
     *
     * Public: the state in the query string is the credential (see the service).
     */
    callback: async (req: Request, res: Response): Promise<void> => {
      try {
        const { userId, teamName } = await slack.completeConnect({
          code: queryString(req.query.code),
          state: queryString(req.query.state),
          providerError: queryString(req.query.error),
          sessionUserId: req.session.userId,
          ip: req.ip ?? null,
        });
        logger.info({ event: 'SLACK_CONNECTED', userId, teamName });
        res.redirect(dashboard('connected'));
      } catch (error) {
        refuse(res, error);
      }
    },
  };
}

export type SlackController = ReturnType<typeof createSlackController>;
