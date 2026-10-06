import type { Request, RequestHandler } from 'express';
import { unauthenticated } from '../../lib/errors.js';
import type { AuthUser, UserRepository } from '../../modules/auth/user.repository.js';
import { destroySession } from './session.js';

declare module 'express-serve-static-core' {
  interface Request {
    /** The signed-in user. Set by `requireAuth`; absent on public routes. */
    user?: AuthUser;
  }
}

/**
 * Lets a request through only if its session belongs to an existing user, and
 * attaches that user to the request.
 *
 * The user is loaded from the database on every request, not cached in the
 * session, so a deleted user loses access at once and the name and avatar
 * shown are always current.
 */
export function requireAuth(users: UserRepository): RequestHandler {
  // Named so the route-order test can find this guard in the router's stack.
  return async function requireAuthGuard(req, _res, next) {
    const userId = req.session.userId;
    if (!userId) throw unauthenticated();

    const user = await users.findById(userId);
    if (!user) {
      // The session outlived its user. Remove it so the cookie stops working.
      await destroySession(req);
      throw unauthenticated();
    }

    req.user = user;
    next();
  };
}

/** The signed-in user of a request that has passed `requireAuth`. */
export function currentUser(req: Request): AuthUser {
  if (!req.user) throw unauthenticated();
  return req.user;
}
