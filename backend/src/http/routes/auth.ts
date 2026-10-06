import { Router } from 'express';
import type { AuthController } from '../controllers/auth.controller.js';

export function authRouter(controller: AuthController): Router {
  const router = Router();

  // GET, because the browser reaches these by navigating. They are the only
  // GET endpoints with an effect, and each is protected by the OAuth state.
  router.get('/auth/google', controller.beginGoogleLogin);
  router.get('/auth/google/callback', controller.completeGoogleLogin);

  return router;
}
