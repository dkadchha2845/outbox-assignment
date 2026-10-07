import { UnrecoverableError } from 'bullmq';
import { newId } from '../lib/ids.js';
import type { AppLogger } from '../lib/logger.js';
import type { EmailForSending, EmailRepository } from '../modules/emails/email.repository.js';
import { buildMessage } from '../modules/mail/message.js';
import { MailSendError, type MailTransport, type SendResult } from '../modules/mail/transport.js';
import type { SendEmailJob, SendEmailJobResult } from '../queues/email-queue.js';
import { deferJob } from './defer.js';

/**
 * What happens when a `send-email` job runs. See docs/QUEUE_DESIGN.md, section 4.
 *
 *   1. Load the email. If it is gone or no longer waiting to be sent, stop.
 *   2. (Rate limiting slots in here in Phase 9.)
 *   3. Claim it: one conditional UPDATE, SCHEDULED → PROCESSING. If no row
 *      changed, another attempt owns it; stop.
 *   4. Hand the message to the mail transport.
 *   5. Record the outcome, guarded by the claim.
 *
 * The claim is what makes sending idempotent. Any number of jobs, workers, or
 * retries may reach step 3 for the same email; the database lets exactly one
 * through, and only that one reaches step 4.
 *
 * The claim is taken immediately before the transport is called, so that the
 * window in which a crash can leave an email in PROCESSING is as short as it
 * can be.
 *
 * When a worker dies
 * ------------------
 * BullMQ notices that a job's worker has stopped renewing its hold and gives
 * the job to another worker. What that worker finds in step 1 says how far the
 * dead one had got (docs/QUEUE_DESIGN.md, section 7):
 *
 *   SCHEDULED    It died before claiming. Nothing was sent. Carry on as normal.
 *   PROCESSING   It died holding the claim: during the send, or after it and
 *                before recording the result. Nobody can know which. The email
 *                is failed as AMBIGUOUS_SMTP_OUTCOME and is not sent again.
 *
 * A row in PROCESSING is only treated as abandoned once its claim is older
 * than any live attempt could hold one. Until then the job waits, as a delayed
 * job, and looks again; it never sends.
 */

/** Stored in `failure_code`. Short, stable, and safe to show. */
export const FAILURE_CODES = {
  /** The mail server refused the message. */
  smtpPermanent: 'SMTP_PERMANENT',
  /** Every allowed attempt met a temporary failure. */
  attemptsExhausted: 'ATTEMPTS_EXHAUSTED',
  /** The server may or may not have accepted the message. Not resent. */
  ambiguous: 'AMBIGUOUS_SMTP_OUTCOME',
  /** The sender was deactivated after the email was scheduled. */
  senderInactive: 'SENDER_INACTIVE',
  /** The job lost its worker repeatedly before the email was ever claimed. Nothing was sent. */
  jobAbandoned: 'JOB_ABANDONED',
} as const;

/**
 * How many times a job may lose its worker before the email is given up on.
 *
 * Losing a worker once is ordinary: a deploy, a crash, a machine going away.
 * A job that loses its worker again and again is probably what is killing
 * them, and must not be handed to every worker in turn forever.
 */
export const MAX_JOB_STALLS = 3;

const MAX_REASON_LENGTH = 500;
const shorten = (text: string): string =>
  text.length <= MAX_REASON_LENGTH ? text : `${text.slice(0, MAX_REASON_LENGTH - 1)}…`;

/** Pauses between tries when recording a completed send fails. */
const RECORD_RETRY_DELAYS_MS = [100, 500, 2000];

export interface EmailProcessorDependencies {
  emails: EmailRepository;
  transport: MailTransport;
  logger: AppLogger;
  /**
   * How long after an email was claimed the claim counts as abandoned. Must be
   * longer than any live attempt can hold a claim, or a slow send would be
   * mistaken for a dead one. From the configuration (`worker.claimStaleAfterMs`).
   */
  claimStaleAfterMs: number;
  now?: () => Date;
  /** Replaced in tests so they do not wait. */
  sleep?: (ms: number) => Promise<void>;
}

export type EmailProcessor = (job: SendEmailJob, token?: string) => Promise<SendEmailJobResult>;

export function createEmailProcessor(deps: EmailProcessorDependencies): EmailProcessor {
  const { emails, transport } = deps;
  const now = deps.now ?? (() => new Date());
  const sleep = deps.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));

  return async function processSendEmail(job, token) {
    const { emailId, campaignId, senderId } = job.data;
    const attempt = job.attemptsMade + 1;
    const log = deps.logger.child({ emailId, campaignId, senderId, jobId: job.id });

    log.info({ event: 'EMAIL_JOB_STARTED', attempt });

    const skip = (reason: string): SendEmailJobResult => {
      log.info({ event: 'EMAIL_CLAIM_SKIPPED', reason });
      return { outcome: 'skipped', reason };
    };

    /** Records a final failure under the given claim and ends the job for good. */
    const failAs = async (claimToken: string, code: string, reason: string): Promise<never> => {
      await emails.markFailed(emailId, claimToken, { failedAt: now(), code, reason });
      log.error({ event: 'EMAIL_FAILED', failureCode: code, reason, attempt });
      // Unrecoverable: BullMQ moves the job to "failed" and does not retry it.
      throw new UnrecoverableError(reason);
    };

    /**
     * The email is in PROCESSING: some attempt claimed it and has not recorded
     * an outcome. Either that attempt is still running, or it is gone.
     */
    const recoverClaimed = async (email: EmailForSending): Promise<SendEmailJobResult> => {
      const claimedAt = email.processingStartedAt?.getTime() ?? 0;
      const abandonedAt = claimedAt + deps.claimStaleAfterMs;

      if (now().getTime() < abandonedAt) {
        // Too recent to call. A live attempt may be mid-send, and its job may
        // have been handed to us only because its worker paused for a while.
        // Look again once it could no longer be alive. This is a delayed job,
        // not a wait in this process, and it does not use up an attempt.
        log.info({
          event: 'EMAIL_CLAIM_SKIPPED',
          reason: 'claimed_by_another_attempt',
          recheckAt: new Date(abandonedAt).toISOString(),
        });
        if (!token) return { outcome: 'skipped', reason: 'claimed_by_another_attempt' };
        return deferJob(job, token, abandonedAt);
      }

      // Whoever claimed it is gone, and the message may or may not have left.
      const reason =
        'The worker sending this email stopped before recording the result. ' +
        'It may or may not have been delivered, so it was not sent again.';
      // Conditional on the claim we saw: if that attempt was alive after all
      // and has just finished, this changes nothing.
      const settled =
        email.claimToken !== null &&
        (await emails.markFailed(emailId, email.claimToken, {
          failedAt: now(),
          code: FAILURE_CODES.ambiguous,
          reason,
        }));
      if (!settled) return skip('claim_resolved_meanwhile');

      log.error({
        event: 'EMAIL_AMBIGUOUS',
        reason: 'abandoned_claim',
        claimedAt: new Date(claimedAt).toISOString(),
        stalls: job.stalledCounter,
      });
      log.error({ event: 'EMAIL_FAILED', failureCode: FAILURE_CODES.ambiguous, reason, attempt });
      throw new UnrecoverableError(reason);
    };

    // --- 1. Load -------------------------------------------------------------------
    const email = await emails.findForSending(emailId);
    if (!email) return skip('email_not_found');
    if (email.status === 'PROCESSING') return recoverClaimed(email);
    // Already sent, failed, or cancelled: nothing to do.
    if (email.status !== 'SCHEDULED') return skip(`status_${email.status.toLowerCase()}`);

    // --- 3. Claim ------------------------------------------------------------------
    const claimToken = newId();
    if (!(await emails.claim(emailId, claimToken, now()))) return skip('claim_lost');

    const fail = (code: string, reason: string): Promise<never> => failAs(claimToken, code, reason);

    // This job has lost its worker again and again without the email ever
    // being claimed. Nothing was sent. Stop here, on the record, instead of
    // passing the job to every worker in turn.
    if (job.stalledCounter > MAX_JOB_STALLS) {
      return fail(
        FAILURE_CODES.jobAbandoned,
        `The worker stopped ${job.stalledCounter} times while starting to send this email. ` +
          'Nothing was sent.',
      );
    }

    if (!email.sender.isActive) {
      return fail(
        FAILURE_CODES.senderInactive,
        'The sender was deactivated before this email was sent.',
      );
    }

    // --- 4. Send -------------------------------------------------------------------
    let result: SendResult;
    try {
      result = await transport.send(email.sender, buildMessage(email));
    } catch (error) {
      // An error the transport could not classify is treated as the worst
      // case: the message may have gone out, so it must not be sent again.
      const failure =
        error instanceof MailSendError
          ? error
          : new MailSendError('ambiguous', 'The mail transport failed unexpectedly.', {
              cause: error,
            });
      const reason = shorten(failure.message);

      if (failure.kind === 'permanent') return fail(FAILURE_CODES.smtpPermanent, reason);

      if (failure.kind === 'ambiguous') {
        log.error({ event: 'EMAIL_AMBIGUOUS', reason, attempt, err: failure.cause });
        return fail(FAILURE_CODES.ambiguous, reason);
      }

      // Transient: the server did not take the message.
      const attemptsAllowed = job.opts.attempts ?? 1;
      if (attempt >= attemptsAllowed) {
        return fail(FAILURE_CODES.attemptsExhausted, `${reason} (after ${attempt} attempts)`);
      }
      // Give the email back so the next attempt can claim it, then let BullMQ
      // schedule that attempt with its backoff.
      await emails.release(emailId, claimToken, reason);
      log.warn({ event: 'EMAIL_RETRY_SCHEDULED', reason, attempt, attemptsAllowed });
      throw failure;
    }

    // --- 5. Record -----------------------------------------------------------------
    // The message is with the mail server now. If writing that down fails, do
    // not let the job fail and be retried, which would lead to a resend; try
    // the write again.
    const sentAt = now();
    for (let recordAttempt = 0; ; recordAttempt += 1) {
      try {
        const recorded = await emails.markSent(emailId, claimToken, {
          sentAt,
          messageId: result.messageId,
          smtpResponse: shorten(result.response),
          previewUrl: result.previewUrl,
        });
        if (!recorded) {
          // Cannot happen while this attempt holds the claim; if it does, say so loudly.
          log.error({
            event: 'EMAIL_AMBIGUOUS',
            reason: 'sent_but_claim_was_lost',
            messageId: result.messageId,
          });
        }
        break;
      } catch (error) {
        const delay = RECORD_RETRY_DELAYS_MS[recordAttempt];
        if (delay === undefined) {
          // Sent, and the database could not be told. The row stays in
          // PROCESSING, which nothing will ever send again. The Message-ID
          // goes in the log, the one place left to put it.
          log.error({
            event: 'EMAIL_AMBIGUOUS',
            reason: 'sent_but_not_recorded',
            messageId: result.messageId,
            err: error,
          });
          // Come back when the claim has expired, to give the row a final
          // status (see recoverClaimed) instead of leaving it PROCESSING forever.
          if (token) return deferJob(job, token, now().getTime() + deps.claimStaleAfterMs);
          throw new UnrecoverableError('The email was sent but its status could not be recorded.');
        }
        await sleep(delay);
      }
    }

    log.info({ event: 'EMAIL_SENT', messageId: result.messageId, attempt });
    return { outcome: 'sent', messageId: result.messageId };
  };
}
