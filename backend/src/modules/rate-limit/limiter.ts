import { readFileSync } from 'node:fs';
import type { RedisClient } from '../../redis/client.js';

/**
 * The per-sender send limiter. See docs/RATE_LIMITING.md.
 *
 * Every send asks here first. The answer comes from one Lua script that Redis
 * runs atomically (acquire.lua), so the limits hold however many worker
 * processes are asking: there is no state in this process to disagree with
 * the state in another.
 */

/** The script, shipped beside this file. The build copies it into `dist`. */
const ACQUIRE_SCRIPT = readFileSync(new URL('./acquire.lua', import.meta.url), 'utf8');

export interface AcquireRequest {
  senderId: string;
  emailId: string;
  /** Most sends allowed in one window for this email (see effective-limits.ts). */
  limit: number;
  /** Least time between two sends of this sender, for this email, in milliseconds. */
  gapMs: number;
}

/**
 * The longest wait that is handed back as part of "go" ("start in N ms")
 * instead of as a delayed job. It is what makes the gap exact: a job usually
 * reaches the limiter a few milliseconds before or after its moment, and
 * without this the few milliseconds would either be given away or cost a
 * round trip through the delayed set every time, each a little later than
 * the last. It is the only time a job waits inside the worker, it is bounded
 * by this constant, and nothing is lost if the process dies during it.
 */
export const INLINE_WAIT_MAX_MS = 500;

/**
 * How late, beyond one gap, an email may arrive and still keep its place in
 * line when it has to wait a little longer. Later than that, it is given a
 * fresh place, so that a backlog after an outage is spread out again instead
 * of every email being told the same time.
 */
export const LATE_GRACE_MS = 60000;

/** Send. The send has been counted against the sender's window. */
export interface GoDecision {
  kind: 'go';
  /**
   * How long to pause before starting, in milliseconds: zero, or at most
   * `INLINE_WAIT_MAX_MS`. Honoring it is what keeps sends a full gap apart.
   */
  startInMs: number;
  /** When the send starts, on Redis's clock, in milliseconds. */
  releasedAt: number;
  /** Start of the window the send was counted in. */
  windowStart: number;
  /** End of that window: when the sender's count starts again from zero. */
  windowEnd: number;
  /** Sends released in that window so far, this one included. */
  sentInWindow: number;
  /**
   * True for exactly one send per sender per window: the one that brought the
   * window up to the limit. This is the trigger for the rate-limit alert.
   */
  limitReached: boolean;
  /** True if this email had been moved to a later window because an earlier one was full. */
  wasDeferred: boolean;
}

/** Not yet. A place has been kept; ask again after `waitMs`. */
export interface WaitDecision {
  kind: 'wait';
  /**
   * How long to wait. A duration, not a clock time, on purpose: it is correct
   * on any host, whatever that host's clock says compared with Redis's.
   */
  waitMs: number;
  /** When the place is, on Redis's clock, in milliseconds. For display. */
  until: number;
  /** Start of the window the place is in. */
  windowStart: number;
  /** True if the wait is because a window was full, not merely because of pacing. */
  deferredByLimit: boolean;
}

export type SlotDecision = GoDecision | WaitDecision;

export interface SendLimiter {
  acquire(request: AcquireRequest): Promise<SlotDecision>;
}

/** What the limiter remembers of the sends it released, for two windows after each. */
export interface ReleaseLog {
  /** The IDs of the emails released for a sender in the window that starts at `windowStart`. */
  releasedIn(senderId: string, windowStart: number): Promise<string[]>;
}

/** A Redis key prefix for one sender. The braces keep a sender's keys in one cluster slot. */
export const senderKeyPrefix = (senderId: string): string => `rl:{${senderId}}`;

type ScriptReply = [
  kind: string,
  waitMs: number,
  slot: string,
  windowStart: string,
  sent: number,
  limitReached: number,
  deferred: number,
];

interface RedisWithAcquire {
  acquireSendSlot(key: string, ...args: (string | number)[]): Promise<ScriptReply>;
}

const ID = /^[0-9A-Za-z_-]{1,64}$/;

export function createSendLimiter(options: {
  /** A connection that waits for Redis when it is away, as a worker's does. */
  redis: RedisClient;
  /** Length of a window in milliseconds. From RATE_LIMIT_WINDOW_MS. */
  windowMs: number;
}): SendLimiter & ReleaseLog {
  const { redis, windowMs } = options;
  if (!Number.isInteger(windowMs) || windowMs <= 0) {
    throw new Error('The rate-limit window must be a positive whole number of milliseconds.');
  }

  // ioredis sends the script once and afterwards calls it by its hash,
  // re-sending it by itself if Redis has forgotten it.
  redis.defineCommand('acquireSendSlot', { numberOfKeys: 1, lua: ACQUIRE_SCRIPT });
  const scripted = redis as unknown as RedisWithAcquire;

  return {
    releasedIn(senderId, windowStart) {
      if (!ID.test(senderId) || !Number.isSafeInteger(windowStart)) {
        throw new Error(
          'The limiter was asked about a sender or window that is not usable in a key.',
        );
      }
      return redis.smembers(`${senderKeyPrefix(senderId)}:rel:${windowStart}`);
    },

    async acquire({ senderId, emailId, limit, gapMs }) {
      // These go into key names. IDs are generated by us, so this never fails
      // in practice; it is here so that it cannot fail quietly.
      if (!ID.test(senderId) || !ID.test(emailId)) {
        throw new Error('The limiter was given an ID that is not usable in a key.');
      }
      if (!Number.isInteger(limit) || limit < 1) {
        throw new Error('The limiter was given a limit that is not a positive whole number.');
      }
      if (!Number.isInteger(gapMs) || gapMs < 0) {
        throw new Error('The limiter was given a gap that is not a whole number of milliseconds.');
      }

      const [kind, waitMs, slot, windowStart, sent, limitReached, deferred] =
        await scripted.acquireSendSlot(
          senderKeyPrefix(senderId),
          emailId,
          limit,
          windowMs,
          gapMs,
          INLINE_WAIT_MAX_MS,
          LATE_GRACE_MS,
        );

      if (kind === 'GO') {
        return {
          kind: 'go',
          startInMs: Math.max(0, waitMs),
          releasedAt: Number(slot),
          windowStart: Number(windowStart),
          windowEnd: Number(windowStart) + windowMs,
          sentInWindow: sent,
          limitReached: limitReached === 1,
          wasDeferred: deferred === 1,
        };
      }
      return {
        kind: 'wait',
        waitMs: Math.max(0, waitMs),
        until: Number(slot),
        windowStart: Number(windowStart),
        deferredByLimit: deferred === 1,
      };
    },
  };
}
