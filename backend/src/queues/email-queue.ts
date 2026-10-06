import { Queue, type Job, type JobsOptions } from 'bullmq';
import type { RedisClient } from '../redis/client.js';
import { EMAIL_QUEUE, type SEND_EMAIL_JOB } from './names.js';

/**
 * What a job carries: identifiers, and nothing else.
 *
 * The recipient, subject, and body are read from PostgreSQL when the job runs.
 * That keeps one source of truth, keeps personal data and large bodies out of
 * Redis, and means the queue dashboard shows nothing sensitive.
 */
export interface SendEmailJobData {
  emailId: string;
  campaignId: string;
  senderId: string;
  userId: string;
  /** ISO timestamp of the planned send time, for whoever reads the dashboard. */
  scheduledAt: string;
}

/** What the worker returns for a job that ran to completion. */
export interface SendEmailJobResult {
  outcome: 'sent' | 'skipped';
  /** Why nothing was sent, when the outcome is `skipped`. */
  reason?: string;
  messageId?: string;
}

export type EmailQueue = Queue<SendEmailJobData, SendEmailJobResult, typeof SEND_EMAIL_JOB>;
export type SendEmailJob = Job<SendEmailJobData, SendEmailJobResult, typeof SEND_EMAIL_JOB>;

/** Wait before the first retry; it doubles for each one after. */
export const DEFAULT_BACKOFF_MS = 30_000;

const SECOND = 1;
const HOUR = 3600 * SECOND;
const DAY = 24 * HOUR;

/**
 * Options every email job gets. A job adds only its own ID and delay.
 *
 *   attempts   How many times the SMTP send may be tried. Only failures the
 *              mail server definitely did not accept are retried.
 *   backoff    30 s, 60 s, 120 s, ... between tries, to give a struggling
 *              server room.
 *   removeOn*  Finished jobs stay visible on the dashboard for a while, then
 *              go, so Redis does not grow without bound. Removing a job does
 *              not make a resend possible: the database, not the job ID, is
 *              what stops a sent email from being sent again.
 */
export function emailJobDefaults(options: { attempts: number; backoffMs?: number }): JobsOptions {
  return {
    attempts: options.attempts,
    backoff: { type: 'exponential', delay: options.backoffMs ?? DEFAULT_BACKOFF_MS },
    removeOnComplete: { age: 1 * DAY, count: 10_000 },
    removeOnFail: { age: 7 * DAY },
  };
}

export function createEmailQueue(options: {
  /** A connection made with `createQueueConnection({ role: 'producer' })`. */
  connection: RedisClient;
  attempts: number;
  /** Shortened by tests so they do not wait half a minute for a retry. */
  backoffMs?: number;
}): EmailQueue {
  return new Queue(EMAIL_QUEUE, {
    connection: options.connection,
    defaultJobOptions: emailJobDefaults(options),
  });
}
