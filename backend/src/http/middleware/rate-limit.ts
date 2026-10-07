import type { Request, RequestHandler } from 'express';
import {
  ipKeyGenerator,
  rateLimit,
  type ClientRateLimitInfo,
  type Options,
  type Store,
} from 'express-rate-limit';
import type { Config } from '../../config/index.js';
import { rateLimited } from '../../lib/errors.js';
import type { RedisClient } from '../../redis/client.js';

/**
 * Request rate limiting for the HTTP API, counted in Redis so that every API
 * instance shares the same counters.
 *
 * This is unrelated to email throttling. If Redis is unreachable these limiters
 * let requests through (availability of the dashboard over abuse protection);
 * the email limiter does the opposite and sends nothing.
 */

/**
 * One atomic step: count the hit, start the window on the first hit, and report
 * how long the window has left. Doing this in a script means two API instances
 * can never both see "first hit" and both reset the expiry.
 *
 * KEYS[1] counter key
 * ARGV[1] window length in milliseconds
 */
const HIT_SCRIPT = `
local hits = redis.call('INCR', KEYS[1])
local ttl = redis.call('PTTL', KEYS[1])
if hits == 1 or ttl < 0 then
  redis.call('PEXPIRE', KEYS[1], ARGV[1])
  ttl = tonumber(ARGV[1])
end
return { hits, ttl }
`;

type RedisWithHitCommand = RedisClient & {
  httpRateLimitHit(key: string, windowMs: number): Promise<[number, number]>;
};

/** An express-rate-limit store backed by Redis. */
export class RedisRateLimitStore implements Store {
  /** Counters live in Redis, not in this process: other instances see them. */
  readonly localKeys = false;
  private readonly redis: RedisWithHitCommand;
  private windowMs = 60_000;

  constructor(
    redis: RedisClient,
    readonly prefix: string,
  ) {
    // ioredis sends the script by hash and re-sends the source if Redis has
    // lost it (after a restart, for example), so there is no load step to fail.
    if (!('httpRateLimitHit' in redis)) {
      redis.defineCommand('httpRateLimitHit', { numberOfKeys: 1, lua: HIT_SCRIPT });
    }
    this.redis = redis as RedisWithHitCommand;
  }

  init(options: Options): void {
    this.windowMs = options.windowMs;
  }

  async increment(key: string): Promise<ClientRateLimitInfo> {
    const [totalHits, ttlMs] = await this.redis.httpRateLimitHit(this.prefix + key, this.windowMs);
    return { totalHits, resetTime: new Date(Date.now() + ttlMs) };
  }

  async decrement(key: string): Promise<void> {
    await this.redis.decr(this.prefix + key);
  }

  async resetKey(key: string): Promise<void> {
    await this.redis.del(this.prefix + key);
  }
}

export interface RateLimiters {
  /** Every API and auth route. */
  general: RequestHandler;
  /** Login and OAuth callbacks: the routes worth brute-forcing. */
  auth: RequestHandler;
  /** Scheduling a campaign, which is expensive. */
  schedule: RequestHandler;
  /**
   * Failed requests to the queue dashboard, per address. Requests that
   * succeed are not counted: the dashboard polls for as long as it is open.
   */
  adminFailures: RequestHandler;
}

export interface RateLimiterDependencies {
  config: Config;
  redis: RedisClient;
  /** Receives store failures. The request that triggered one is let through. */
  onStoreError: (error: unknown) => void;
}

/**
 * Who a request is counted against: the signed-in user if there is one,
 * otherwise the client's address. Counting by user means two people behind the
 * same office network do not share a budget, and one user cannot get a bigger
 * budget by changing networks.
 */
function clientKey(req: Request): string {
  const userId = (req as Request & { session?: { userId?: string } }).session?.userId;
  return userId ? `user:${userId}` : `ip:${ipKeyGenerator(req.ip ?? 'unknown')}`;
}

/** Always the client's address. For routes hit before anyone is signed in. */
function addressKey(req: Request): string {
  return `ip:${ipKeyGenerator(req.ip ?? 'unknown')}`;
}

export function createRateLimiters(deps: RateLimiterDependencies): RateLimiters {
  const { windowMs, general, auth, schedule } = deps.config.apiRateLimit;

  const limiter = (
    name: string,
    limit: number,
    keyGenerator: (req: Request) => string = clientKey,
    options: { failuresOnly?: boolean } = {},
  ): RequestHandler =>
    rateLimit({
      windowMs,
      limit,
      skipSuccessfulRequests: options.failuresOnly ?? false,
      store: new RedisRateLimitStore(deps.redis, `http-rl:${name}:`),
      keyGenerator,
      // RateLimit-* headers (IETF draft), not the legacy X-RateLimit-* ones.
      standardHeaders: 'draft-8',
      legacyHeaders: false,
      passOnStoreError: true,
      logger: {
        error: (error: unknown) => deps.onStoreError(error),
        warn: (error: unknown) => deps.onStoreError(error),
      },
      handler: (req, _res, next) => {
        const resetTime = (req as Request & { rateLimit?: { resetTime?: Date } }).rateLimit
          ?.resetTime;
        const seconds = resetTime ? (resetTime.getTime() - Date.now()) / 1000 : windowMs / 1000;
        next(rateLimited(seconds));
      },
    });

  return {
    general: limiter('general', general),
    // Per address even when signed in: these are the routes worth brute-forcing.
    auth: limiter('auth', auth, addressKey),
    schedule: limiter('schedule', schedule),
    // The same budget as a login: it is a login.
    adminFailures: limiter('admin', auth, addressKey, { failuresOnly: true }),
  };
}
