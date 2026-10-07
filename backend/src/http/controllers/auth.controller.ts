import type { Request, Response } from 'express';
import type { Config } from '../../config/index.js';
import type { AppLogger } from '../../lib/logger.js';
import {
  type AuthService,
  LOGIN_SERVER_ERROR,
  LoginRefusedError,
  PENDING_LOGIN_TTL_MS,
} from '../../modules/auth/auth.service.js';
import { sendSuccess } from '../envelope.js';
import { currentUser } from '../middleware/require-auth.js';
import { destroySession, regenerateSession, saveSession } from '../middleware/session.js';

export interface AuthControllerDependencies {
  config: Config;
  auth: AuthService;
  logger: AppLogger;
}

/** A query parameter as a single string, or undefined if absent or repeated. */
function queryString(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/**
 * Login, logout, and "who am I".
 *
 * The two Google endpoints are reached by the browser navigating, not by the
 * dashboard's JavaScript, so they answer with redirects: to Google, to the
 * dashboard, or back to the login page with an error code.
 *
 * The redirect targets are fixed. No part of them comes from the request, so
 * these endpoints cannot be used to bounce a user to another site.
 */
export function createAuthController(deps: AuthControllerDependencies) {
  const { config, auth, logger } = deps;
  const loginPage = (error: string): string =>
    `${config.http.frontendOrigin}/login?error=${encodeURIComponent(error)}`;

  const refuse = (res: Response, error: unknown): void => {
    if (error instanceof LoginRefusedError) {
      logger.warn({ event: 'LOGIN_REFUSED', refusal: error.refusal, detail: error.detail });
      res.redirect(loginPage(error.refusal));
      return;
    }
    // Anything else is ours: a dependency down, or a bug. The user gets a
    // generic code; the cause goes to the log.
    logger.error({ event: 'UNEXPECTED_ERROR', err: error, path: res.req.path });
    res.redirect(loginPage(LOGIN_SERVER_ERROR));
  };

  return {
    /** GET /auth/google */
    beginGoogleLogin: async (req: Request, res: Response): Promise<void> => {
      try {
        const { url, pending } = await auth.begin();
        req.session.pendingLogin = pending;
        // A session that exists only to carry a login attempt lives only as
        // long as the attempt can: ten minutes, not the seven days of a
        // signed-in session. An abandoned attempt cleans itself up. Logging in
        // replaces this session with a new one that has the full lifetime.
        if (!req.session.userId) req.session.cookie.maxAge = PENDING_LOGIN_TTL_MS;
        // The redirect must not go out before the state is safely stored.
        await saveSession(req);
        res.redirect(url);
      } catch (error) {
        refuse(res, error);
      }
    },

    /** GET /auth/google/callback */
    completeGoogleLogin: async (req: Request, res: Response): Promise<void> => {
      const pending = req.session.pendingLogin;
      // Single use: whatever happens next, this attempt cannot be replayed.
      delete req.session.pendingLogin;

      try {
        const { user, outcome } = await auth.complete({
          code: queryString(req.query.code),
          state: queryString(req.query.state),
          providerError: queryString(req.query.error),
          pending,
          ip: req.ip ?? null,
        });

        // A new session ID for the authenticated session: whatever ID this
        // browser had before logging in is now worthless to anyone who knew it.
        await regenerateSession(req);
        req.session.userId = user.id;
        await saveSession(req);

        logger.info({ event: 'LOGIN_SUCCEEDED', userId: user.id, outcome });
        res.redirect(`${config.http.frontendOrigin}/`);
      } catch (error) {
        refuse(res, error);
      }
    },

    /**
     * POST /api/auth/logout
     *
     * Deletes the session on the server, so the cookie stops working everywhere
     * at once, including any copy of it. Safe to call without a session.
     */
    logout: async (req: Request, res: Response): Promise<void> => {
      const userId = req.session.userId;

      await destroySession(req);
      res.clearCookie(config.session.cookieName, {
        path: '/',
        httpOnly: true,
        sameSite: 'lax',
        secure: config.session.cookieSecure,
      });

      if (userId) {
        logger.info({ event: 'LOGOUT', userId });
        // The user is logged out whether or not the record can be written.
        await auth.recordLogout(userId, { ip: req.ip ?? null }).catch((error: unknown) => {
          logger.error({ event: 'UNEXPECTED_ERROR', err: error, path: req.path });
        });
      }

      res.status(204).end();
    },

    /** GET /api/auth/me */
    me: (req: Request, res: Response): void => {
      const { id, email, name, avatarUrl } = currentUser(req);
      sendSuccess(res, { id, email, name, avatarUrl });
    },
  };
}

export type AuthController = ReturnType<typeof createAuthController>;
