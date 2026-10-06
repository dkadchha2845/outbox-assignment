import { withTimeout } from '../lib/timeout.js';
import type { EmailRepository } from '../modules/emails/email.repository.js';
import type { EmailQueue } from './email-queue.js';
import { emailJobId, SEND_EMAIL_JOB } from './names.js';

/**
 * Creates the BullMQ delayed job for every stored email that does not have
 * one yet.
 *
 * This is the scheduling mechanism. Each job is added with
 * `delay = scheduledAt - now`; BullMQ keeps it in a sorted set in Redis,
 * scored by its due time, and hands it to a worker when that time comes. There
 * is no timer in this process and nothing polls for due emails.
 *
 * Why it works from the database instead of from the request
 * ----------------------------------------------------------
 * A campaign is stored in PostgreSQL first and enqueued second. If the process
 * dies in between, emails exist without jobs. Those rows are recognizable
 * (`enqueued_at IS NULL`), so the same routine that enqueues a new campaign
 * also repairs an interrupted one. It runs in three places:
 *
 *   - right after a schedule request commits, for that campaign;
 *   - when a schedule request is retried with the same Idempotency-Key;
 *   - once when the API starts, for anything left over.
 *
 * Running it twice is harmless: job IDs are derived from email IDs, and BullMQ
 * ignores an add for an ID that already exists. A job that is already in Redis
 * is never touched, so nothing is "rebuilt" and no timer is reset.
 */
export interface EmailEnqueuer {
  /**
   * @param scope Limit the work to one campaign. Without it, every email that
   *   lacks a job is enqueued.
   * @param options.signal Stops the work between batches, for shutdown. What
   *   was enqueued before the stop stays enqueued; the rest is picked up next
   *   time.
   * @returns How many emails were given jobs.
   * @throws If Redis cannot be reached. Whatever was enqueued before the
   *   failure stays enqueued and marked; the rest is picked up next time.
   */
  enqueuePending(
    scope?: { campaignId?: string },
    options?: { signal?: AbortSignal },
  ): Promise<number>;
}

/** One `addBulk` call. Large enough to be efficient, small enough to be one quick Redis script. */
const CHUNK_SIZE = 500;

/**
 * BullMQ waits for its Redis connection without a limit, so an unreachable
 * Redis would hang the HTTP request that is trying to schedule. This is the
 * limit: after it, the request fails with a clear error and can be retried.
 */
const DEFAULT_ADD_TIMEOUT_MS = 5000;

export function createEmailEnqueuer(deps: {
  queue: EmailQueue;
  emails: EmailRepository;
  addTimeoutMs?: number;
  now?: () => number;
}): EmailEnqueuer {
  const { queue, emails } = deps;
  const now = deps.now ?? Date.now;
  const addTimeoutMs = deps.addTimeoutMs ?? DEFAULT_ADD_TIMEOUT_MS;

  return {
    async enqueuePending(scope = {}, options = {}) {
      let enqueued = 0;
      let afterId: string | undefined;

      for (;;) {
        // Checked between batches, never in the middle of one: a batch is
        // either wholly added and marked, or not started.
        if (options.signal?.aborted) return enqueued;

        const pending = await emails.findPendingEnqueue({
          campaignId: scope.campaignId,
          afterId,
          limit: CHUNK_SIZE,
        });
        if (pending.length === 0) return enqueued;

        const current = now();
        await withTimeout(
          queue.addBulk(
            pending.map((email) => ({
              name: SEND_EMAIL_JOB,
              data: {
                emailId: email.id,
                campaignId: email.campaignId,
                senderId: email.senderId,
                userId: email.userId,
                scheduledAt: email.scheduledAt.toISOString(),
              },
              opts: {
                jobId: emailJobId(email.id),
                // An email whose time has already passed (the API was down, or
                // "start now") is due immediately.
                delay: Math.max(0, email.scheduledAt.getTime() - current),
              },
            })),
          ),
          addTimeoutMs,
          'Adding jobs to the queue',
        );

        // Marked only after Redis has the jobs. If this update were lost, the
        // rows would be enqueued again later, which changes nothing.
        await emails.markEnqueued(
          pending.map((email) => email.id),
          new Date(current),
        );

        enqueued += pending.length;
        // Paging by ID guarantees progress even if a row could not be marked.
        afterId = pending.at(-1)?.id;
      }
    },
  };
}
