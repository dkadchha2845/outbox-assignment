import type { Request, RequestHandler } from 'express';
import session, { type SessionData } from 'express-session';
import type { Config } from '../../config/index.js';
import { serviceUnavailable } from '../../lib/errors.js';
import type { PendingLogin } from '../../modules/auth/auth.service.js';
import type { RedisClient } from '../../redis/client.js';

declare module 'express-session' {
  interface SessionData {
    /** Present once the user has logged in. The only identity a session holds. */
    userId?: string;
    pendingLogin?: PendingLogin;
  }
}

type Callback = (error?: unknown) => void;

/**
 * Sessions stored in Redis, so logging out (or deleting the key) ends a
 * session immediately and every API instance sees the same sessions.
 *
 * Written against ioredis because that is the client the rest of the backend
 * and BullMQ use; the usual package for this (connect-redis) supports only the
 * `redis` client.
 *
 * A Redis failure becomes a 503, not a 500: the request is fine, a dependency
 * is not, and the client is told to retry.
 */
export class RedisSessionStore extends session.Store {
  constructor(
    private readonly redis: RedisClient,
    private readonly options: { prefix: string; ttlMs: number },
  ) {
    super();
  }

  private key(sid: string): string {
    return this.options.prefix + sid;
  }

  /** A session lives as long as its cookie. */
  private ttlMs(data: SessionData): number {
    const expires = data.cookie.expires;
    const remaining = expires ? new Date(expires).getTime() - Date.now() : this.options.ttlMs;
    return Math.max(1, Math.ceil(remaining));
  }

  private static unavailable(cause: unknown): Error {
    return serviceUnavailable(
      'SERVICE_UNAVAILABLE',
      'Sign-in is temporarily unavailable. Please try again shortly.',
      cause,
    );
  }

  override get(sid: string, callback: (error: unknown, data?: SessionData | null) => void): void {
    this.redis.get(this.key(sid)).then(
      (raw) => {
        if (raw === null) return callback(null, null);
        try {
          callback(null, JSON.parse(raw) as SessionData);
        } catch {
          // Unreadable data is the same as no session: the user logs in again.
          callback(null, null);
        }
      },
      (error: unknown) => callback(RedisSessionStore.unavailable(error)),
    );
  }

  override set(sid: string, data: SessionData, callback?: Callback): void {
    this.redis.set(this.key(sid), JSON.stringify(data), 'PX', this.ttlMs(data)).then(
      () => callback?.(),
      (error: unknown) => callback?.(RedisSessionStore.unavailable(error)),
    );
  }

  /** Extends the lifetime of an unchanged session without rewriting it. */
  override touch(sid: string, data: SessionData, callback?: () => void): void {
    this.redis.pexpire(this.key(sid), this.ttlMs(data)).then(
      () => callback?.(),
      // A missed extension is harmless: the session keeps its previous expiry.
      () => callback?.(),
    );
  }

  override destroy(sid: string, callback?: Callback): void {
    this.redis.del(this.key(sid)).then(
      () => callback?.(),
      (error: unknown) => callback?.(RedisSessionStore.unavailable(error)),
    );
  }
}

export const SESSION_KEY_PREFIX = 'sess:';

/**
 * Cookie-based sessions. The cookie carries only a signed, random session ID;
 * everything else stays on the server.
 *
 *   HttpOnly   page scripts cannot read it, so an XSS bug cannot steal it
 *   SameSite   Lax: not sent on cross-site POSTs, which blocks request forgery,
 *              but still sent when the user arrives back from Google
 *   Secure     HTTPS only, whenever the dashboard is served over HTTPS
 *
 * No session is created until something is stored in it, so anonymous
 * requests cost nothing in Redis.
 */
export function sessionMiddleware(config: Config, redis: RedisClient): RequestHandler {
  return session({
    name: config.session.cookieName,
    secret: config.session.secret,
    store: new RedisSessionStore(redis, {
      prefix: SESSION_KEY_PREFIX,
      ttlMs: config.session.ttlMs,
    }),
    resave: false,
    saveUninitialized: false,
    // Each request pushes the expiry out, so only an idle session times out.
    rolling: true,
    proxy: config.http.trustProxy > 0,
    cookie: {
      httpOnly: true,
      sameSite: 'lax',
      secure: config.session.cookieSecure,
      maxAge: config.session.ttlMs,
      path: '/',
    },
  });
}

const toError = (error: unknown): Error =>
  error instanceof Error ? error : new Error('The session store reported a failure.');

/**
 * Replaces the session with a new, empty one under a new ID. Done at login so
 * that an ID an attacker planted or observed beforehand is worthless afterwards.
 */
export function regenerateSession(req: Request): Promise<void> {
  return new Promise((resolve, reject) => {
    req.session.regenerate((error: unknown) => {
      if (error) reject(toError(error));
      else resolve();
    });
  });
}

/** Writes the session to the store now, before the response is sent. */
export function saveSession(req: Request): Promise<void> {
  return new Promise((resolve, reject) => {
    req.session.save((error: unknown) => {
      if (error) reject(toError(error));
      else resolve();
    });
  });
}

/** Deletes the session from the store. */
export function destroySession(req: Request): Promise<void> {
  return new Promise((resolve, reject) => {
    req.session.destroy((error: unknown) => {
      if (error) reject(toError(error));
      else resolve();
    });
  });
}
