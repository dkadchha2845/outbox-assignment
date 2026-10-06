import type { RequestHandler } from 'express';
import type { Config } from '../../config/index.js';
import { originNotAllowed } from '../../lib/errors.js';

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Cross-site request forgery defence for a cookie-authenticated API.
 *
 * A forged request is one a browser sends from another site, carrying the
 * victim's session cookie. Browsers attach an `Origin` header to every such
 * state-changing request, and scripts cannot set or remove it. So any write
 * whose Origin is present and is not the dashboard is refused.
 *
 * A request with no Origin at all (curl, Postman, a server) did not come from
 * a browser page, carries no ambient cookie, and so cannot be a forgery; it is
 * allowed through and still has to authenticate like any other request.
 *
 * This is the second layer. The first is the session cookie's SameSite=Lax
 * attribute, which stops the browser from sending the cookie on cross-site
 * writes in the first place.
 */
export function originCheck(config: Config): RequestHandler {
  const allowed = config.http.frontendOrigin;

  return (req, _res, next) => {
    if (SAFE_METHODS.has(req.method)) {
      next();
      return;
    }

    const origin = req.get('origin');
    const crossSite = req.get('sec-fetch-site') === 'cross-site';

    if ((origin !== undefined && origin !== allowed) || (origin === undefined && crossSite)) {
      next(originNotAllowed());
      return;
    }

    next();
  };
}
