import { DelayedError, type Job } from 'bullmq';

/**
 * Puts a job that is currently running back into the delayed set until
 * `untilMs`, and ends this run of it.
 *
 * This is how a job waits for something (a rate-limit slot, another attempt
 * to finish) without a timer in this process: the wait is a delayed job in
 * Redis, so it survives a restart, and the worker is free for other jobs in
 * the meantime.
 *
 * BullMQ treats the `DelayedError` thrown here as "moved, not failed": it does
 * not count as an attempt and does not trigger the retry backoff.
 *
 * @param token The lock token BullMQ passed to the processor. It proves this
 *   worker holds the job.
 */
export async function deferJob(
  job: Job,
  token: string | undefined,
  untilMs: number,
): Promise<never> {
  if (!token) throw new Error('A job can only be deferred by the worker that is processing it.');

  await job.moveToDelayed(untilMs, token);
  throw new DelayedError();
}
