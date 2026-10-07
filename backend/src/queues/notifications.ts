import { Queue, type Job } from 'bullmq';
import { withTimeout } from '../lib/timeout.js';
import type { RedisClient } from '../redis/client.js';
import { NOTIFICATIONS_QUEUE, RATE_LIMIT_ALERT_JOB, rateLimitAlertJobId } from './names.js';

/**
 * The notifications queue: alerts for people, kept apart from email.
 *
 * The email worker never talks to Slack. When the limiter tells it a sender
 * has just reached its limit, it adds one small job here and gets on with the
 * email. A separate worker takes the job and deals with Slack, with its own
 * retries. So Slack being slow, down, or disconnected cannot delay or fail an
 * email: the two do not share a job, a retry, or a failure.
 */

/** A sender reached its limit for a window. Identifiers and numbers only. */
export interface RateLimitAlertJobData {
  userId: string;
  senderId: string;
  /** The email whose send reached the limit. It is not one of the deferred ones. */
  emailId: string;
  /** Start and end of the window, on Redis's clock, in milliseconds. */
  windowStart: number;
  windowEnd: number;
  /** The limit that was reached. */
  limit: number;
}

export interface NotificationJobResult {
  outcome: 'sent' | 'skipped' | 'failed' | 'already_handled';
  detail?: string;
}

export type NotificationsQueue = Queue<
  RateLimitAlertJobData,
  NotificationJobResult,
  typeof RATE_LIMIT_ALERT_JOB
>;
export type RateLimitAlertJob = Job<
  RateLimitAlertJobData,
  NotificationJobResult,
  typeof RATE_LIMIT_ALERT_JOB
>;

/** Tries at posting one alert, when Slack is down or unreachable. */
export const ALERT_ATTEMPTS = 3;
const DEFAULT_BACKOFF_MS = 10_000;
const DAY_SECONDS = 24 * 3600;

export function createNotificationsQueue(options: {
  /** A connection made with `createQueueConnection({ role: 'producer' })`. */
  connection: RedisClient;
  /** Shortened by tests so they do not wait for a retry. */
  backoffMs?: number;
}): NotificationsQueue {
  return new Queue(NOTIFICATIONS_QUEUE, {
    connection: options.connection,
    defaultJobOptions: {
      attempts: ALERT_ATTEMPTS,
      backoff: { type: 'exponential', delay: options.backoffMs ?? DEFAULT_BACKOFF_MS },
      // Kept for longer than a window, so that the job ID goes on refusing a
      // second alert for the same window while it could still matter.
      removeOnComplete: { age: 7 * DAY_SECONDS, count: 10_000 },
      removeOnFail: { age: 7 * DAY_SECONDS },
    },
  });
}

/** What the email worker uses to say "this sender just reached its limit". */
export interface RateLimitAlerts {
  limitReached(event: RateLimitAlertJobData): Promise<void>;
}

/**
 * BullMQ waits for Redis without a limit. An email is about to be sent when
 * this is called, and it must not wait on an alert.
 */
const DEFAULT_ADD_TIMEOUT_MS = 2000;

export function createRateLimitAlerts(deps: {
  queue: NotificationsQueue;
  addTimeoutMs?: number;
}): RateLimitAlerts {
  return {
    async limitReached(event) {
      await withTimeout(
        deps.queue.add(RATE_LIMIT_ALERT_JOB, event, {
          // One job per sender per window, whoever adds it and however often.
          jobId: rateLimitAlertJobId(event.senderId, event.windowStart),
        }),
        deps.addTimeoutMs ?? DEFAULT_ADD_TIMEOUT_MS,
        'Adding the rate-limit alert job',
      );
    },
  };
}
