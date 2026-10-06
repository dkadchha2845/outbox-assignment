import { Router } from 'express';
import { z } from 'zod';
import { unauthenticated } from '../../lib/errors.js';
import { constantTimeEqual } from '../../lib/secure-compare.js';
import type { UserRepository } from '../../modules/auth/user.repository.js';
import { sendSuccess } from '../envelope.js';
import { regenerateSession, saveSession } from '../middleware/session.js';
import { validated } from '../middleware/validate.js';

const testLoginBody = z.object({
  secret: z.string().min(1),
  email: z.email().transform((value) => value.trim().toLowerCase()),
  name: z.string().trim().min(1).max(200).optional(),
});

/**
 * POST /auth/test-login — a way to get a session without a Google account, for
 * automated tests only.
 *
 * It exists only when E2E_AUTH_BYPASS_SECRET is configured, and the
 * environment validation accepts that variable only when NODE_ENV is "test":
 * a development or production process that has it set refuses to start. The
 * caller must also present the secret. So this route cannot be reached in any
 * real deployment, by configuration mistake or otherwise.
 *
 * The session it creates is an ordinary one, made exactly as the Google
 * callback makes it, so everything after login behaves the same in tests.
 */
export function testLoginRouter(deps: { secret: string; users: UserRepository }): Router {
  const router = Router();

  router.post(
    '/auth/test-login',
    validated({ body: testLoginBody }, async ({ body }, req, res) => {
      if (!constantTimeEqual(body.secret, deps.secret)) throw unauthenticated();

      const user = await deps.users.findOrCreateByEmail(body.email, body.name ?? body.email);

      await regenerateSession(req);
      req.session.userId = user.id;
      await saveSession(req);

      sendSuccess(res, user);
    }),
  );

  return router;
}
