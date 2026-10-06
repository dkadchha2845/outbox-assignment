import { Router } from 'express';
import type { UserRepository } from '../../modules/auth/user.repository.js';
import type { AuthController } from '../controllers/auth.controller.js';
import type { CampaignsController } from '../controllers/campaigns.controller.js';
import type { EmailsController } from '../controllers/emails.controller.js';
import type { RecipientsController } from '../controllers/recipients.controller.js';
import type { SendersController } from '../controllers/senders.controller.js';
import type { RequestHandler } from 'express';
import { requireAuth } from '../middleware/require-auth.js';

export interface ApiRouterDependencies {
  users: UserRepository;
  authController: AuthController;
  sendersController: SendersController;
  emailsController: EmailsController;
  recipientsController: RecipientsController;
  campaignsController: CampaignsController;
  /** Reads one uploaded file into memory, within the configured size limit. */
  upload: RequestHandler;
  /** A tighter request limit for scheduling, which is expensive. */
  scheduleLimiter: RequestHandler;
}

/**
 * Everything under /api.
 *
 * Access is denied by default: the authentication guard is installed on the
 * router itself, so every route registered after it is protected without
 * having to remember to protect it, and a path that does not exist answers 401
 * to an anonymous caller rather than revealing that it does not exist.
 *
 * The few public routes are registered above the guard, where they are easy to
 * see and to review. A test fails if a route appears there that is not on its
 * list of intended public routes.
 */
export function apiRouter(deps: ApiRouterDependencies): Router {
  const router = Router();

  // --- Public routes ---------------------------------------------------------
  // Logging out with no session is a no-op, not an error, so it needs no guard.
  router.post('/auth/logout', deps.authController.logout);

  router.use(requireAuth(deps.users));

  // --- Authenticated routes --------------------------------------------------
  router.get('/auth/me', deps.authController.me);

  router.get('/senders', deps.sendersController.list);
  router.post('/senders', deps.sendersController.create);
  router.patch('/senders/:id', deps.sendersController.update);

  router.post('/emails/recipients/parse', deps.upload, deps.recipientsController.parse);
  router.post('/emails/schedule', deps.scheduleLimiter, deps.campaignsController.schedule);

  // The fixed paths come before `/:id`, or "scheduled" would be read as an ID.
  router.get('/emails/scheduled', deps.emailsController.listScheduled);
  router.get('/emails/sent', deps.emailsController.listSent);
  router.get('/emails/counts', deps.emailsController.counts);
  router.get('/emails/:id', deps.emailsController.detail);

  return router;
}
