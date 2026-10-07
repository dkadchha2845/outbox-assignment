import { afterAll } from 'vitest';
import {
  createSendLimiter,
  type AcquireRequest,
  type GoDecision,
  type ReleaseLog,
  type SendLimiter,
} from '../../src/modules/rate-limit/limiter.js';
import { createQueueConnection, type RedisClient } from '../../src/redis/client.js';
import { testRedisUrl } from './env.js';

/**
 * Real limiters on the test Redis database, each on its own connection, the
 * way separate worker processes each have their own. Use together with
 * `useTestRedis()`, which empties the database before each test.
 */
export function useTestLimiters(): {
  /** A limiter on a new connection. */
  create: (options: { windowMs: number }) => SendLimiter & ReleaseLog;
} {
  const connections: RedisClient[] = [];

  afterAll(() => {
    for (const connection of connections) connection.disconnect();
  });

  return {
    create(options) {
      const redis = createQueueConnection({
        url: testRedisUrl(),
        name: `test-limiter-${connections.length + 1}`,
        role: 'worker',
        onError: () => {},
      });
      connections.push(redis);
      return createSendLimiter({ redis, ...options });
    },
  };
}

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Does what a job does with the limiter: ask, and if told to wait, wait that
 * long and ask again, until told to go. Returns the release and how many
 * times it had to ask.
 */
export async function acquireUntilReleased(
  limiter: SendLimiter,
  request: AcquireRequest,
): Promise<GoDecision & { asked: number; emailId: string }> {
  for (let asked = 1; ; asked += 1) {
    const decision = await limiter.acquire(request);
    if (decision.kind === 'go') {
      // As the worker does: pause for the moment it was told to, then send.
      if (decision.startInMs > 0) await sleep(decision.startInMs);
      return { ...decision, asked, emailId: request.emailId };
    }
    await sleep(decision.waitMs);
  }
}

/** Redis's own clock, in milliseconds: the clock the limiter measures with. */
export async function redisNow(redis: RedisClient): Promise<number> {
  const [seconds, microseconds] = await redis.time();
  return Number(seconds) * 1000 + Math.floor(Number(microseconds) / 1000);
}

/** Resolves just after the next window of the given length begins, on Redis's clock. */
export async function atStartOfNextWindow(redis: RedisClient, windowMs: number): Promise<number> {
  const now = await redisNow(redis);
  const next = now - (now % windowMs) + windowMs;
  await sleep(next - now + 15);
  return next;
}

/** How many releases fell in each window, in window order. */
export function perWindow(releases: { windowStart: number }[]): number[] {
  const counts = new Map<number, number>();
  for (const release of releases) {
    counts.set(release.windowStart, (counts.get(release.windowStart) ?? 0) + 1);
  }
  return [...counts.entries()].sort(([a], [b]) => a - b).map(([, count]) => count);
}

/**
 * A limiter that always says "go, now". For tests whose subject is something
 * other than pacing: with the real one, several emails from one sender would
 * be sent two seconds apart and those tests would take minutes. Tests about
 * pacing use the real limiter.
 */
export function noLimit(): SendLimiter {
  let released = 0;
  return {
    acquire() {
      released += 1;
      const now = Date.now();
      return Promise.resolve({
        kind: 'go',
        startInMs: 0,
        releasedAt: now,
        windowStart: now - (now % 3_600_000),
        windowEnd: now - (now % 3_600_000) + 3_600_000,
        sentInWindow: released,
        limitReached: false,
        wasDeferred: false,
      });
    },
  };
}
