import { Worker } from 'bullmq';
import type { AppLogger } from '../lib/logger.js';
import type { SendEmailJobData, SendEmailJobResult } from '../queues/email-queue.js';
import { EMAIL_QUEUE, type SEND_EMAIL_JOB } from '../queues/names.js';
import type { RedisClient } from '../redis/client.js';
import type { EmailProcessor } from './email-send.processor.js';

export type EmailSendWorker = Worker<SendEmailJobData, SendEmailJobResult, typeof SEND_EMAIL_JOB>;

export interface EmailSendWorkerOptions {
  /** A connection made with `createQueueConnection({ role: 'worker' })`. */
  connection: RedisClient;
  /** How many jobs this process handles at once. From WORKER_CONCURRENCY. */
  concurrency: number;
  /**
   * How long a worker may hold a job without renewing its lock before BullMQ
   * concludes the worker has died and gives the job to another. Renewal
   * happens automatically at half this interval while the process is alive.
   * From WORKER_LOCK_DURATION_MS.
   */
  lockDurationMs: number;
  processor: EmailProcessor;
  logger: AppLogger;
}

/**
 * Starts consuming the email queue.
 *
 * Any number of these may run, in any number of processes. They coordinate
 * only through Redis (which job each holds) and PostgreSQL (which attempt owns
 * each email); none of them keeps state about emails in memory.
 */
export function createEmailSendWorker(options: EmailSendWorkerOptions): EmailSendWorker {
  const worker: EmailSendWorker = new Worker(EMAIL_QUEUE, options.processor, {
    connection: options.connection,
    concurrency: options.concurrency,
    lockDuration: options.lockDurationMs,
    // How often each worker looks for jobs whose worker has gone.
    stalledInterval: options.lockDurationMs,
    // BullMQ's own limit on how often a job may lose its worker is switched
    // off, because of what it does when the limit is reached: it fails the
    // job without running the processor. The email's row would then be left
    // as it was, SCHEDULED or PROCESSING, with no job and nothing to say why.
    // The processor applies the limit instead (MAX_JOB_STALLS), where it can
    // record the outcome on the email.
    maxStalledCount: Number.MAX_SAFE_INTEGER,
  });

  // Connection problems. BullMQ reconnects on its own; without a listener
  // Node would treat these as uncaught.
  worker.on('error', (error) => {
    options.logger.error({ event: 'REDIS_ERROR', err: error });
  });

  return worker;
}
