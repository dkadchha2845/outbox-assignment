import { Worker } from 'bullmq';
import type { AppLogger } from '../lib/logger.js';
import { NOTIFICATIONS_QUEUE, type RATE_LIMIT_ALERT_JOB } from '../queues/names.js';
import type { NotificationJobResult, RateLimitAlertJobData } from '../queues/notifications.js';
import type { RedisClient } from '../redis/client.js';
import type { NotificationProcessor } from './notifications.processor.js';

export type NotificationsWorker = Worker<
  RateLimitAlertJobData,
  NotificationJobResult,
  typeof RATE_LIMIT_ALERT_JOB
>;

/**
 * Starts consuming the notifications queue. Only BullMQ wiring: what a job
 * does is in notifications.processor.ts.
 *
 * It runs in the worker process beside the email worker, but shares nothing
 * with it except the process: a different queue, and so different jobs,
 * retries, and failures.
 */
export function createNotificationsWorker(options: {
  /** A connection made with `createQueueConnection({ role: 'worker' })`. */
  connection: RedisClient;
  processor: NotificationProcessor;
  logger: AppLogger;
}): NotificationsWorker {
  const worker: NotificationsWorker = new Worker(NOTIFICATIONS_QUEUE, options.processor, {
    connection: options.connection,
    // Alerts are rare: at most one per sender per window.
    concurrency: 2,
  });

  worker.on('error', (error) => {
    options.logger.error({ event: 'REDIS_ERROR', err: error });
  });

  return worker;
}
