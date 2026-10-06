import { UnrecoverableError } from 'bullmq';
import { newId } from '../lib/ids.js';
import type { AppLogger } from '../lib/logger.js';
import type { EmailRepository } from '../modules/emails/email.repository.js';
import { buildMessage } from '../modules/mail/message.js';
import { MailSendError, type MailTransport, type SendResult } from '../modules/mail/transport.js';
import type { SendEmailJob, SendEmailJobResult } from '../queues/email-queue.js';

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
} as const;

const MAX_REASON_LENGTH = 500;
const shorten = (text: string): string =>
  text.length <= MAX_REASON_LENGTH ? text : `${text.slice(0, MAX_REASON_LENGTH - 1)}…`;

/** Pauses between tries when recording a completed send fails. */
const RECORD_RETRY_DELAYS_MS = [100, 500, 2000];

export interface EmailProcessorDependencies {
  emails: EmailRepository;
  transport: MailTransport;
  logger: AppLogger;
  now?: () => Date;
  /** Replaced in tests so they do not wait. */
  sleep?: (ms: number) => Promise<void>;
}

export type EmailProcessor = (job: SendEmailJob, token?: string) => Promise<SendEmailJobResult>;

export function createEmailProcessor(deps: EmailProcessorDependencies): EmailProcessor {
  const { emails, transport } = deps;
  const now = deps.now ?? (() => new Date());
  const sleep = deps.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));

  return async function processSendEmail(job) {
    const { emailId, campaignId, senderId } = job.data;
    const attempt = job.attemptsMade + 1;
    const log = deps.logger.child({ emailId, campaignId, senderId, jobId: job.id });

    log.info({ event: 'EMAIL_JOB_STARTED', attempt });

    const skip = (reason: string): SendEmailJobResult => {
      log.info({ event: 'EMAIL_CLAIM_SKIPPED', reason });
      return { outcome: 'skipped', reason };
    };

    // --- 1. Load -------------------------------------------------------------------
    const email = await emails.findForSending(emailId);
    if (!email) return skip('email_not_found');
    // Already sent, failed, cancelled, or being sent by another attempt: not ours.
    // (What to do about an email stuck in PROCESSING is Task 8.4.)
    if (email.status !== 'SCHEDULED') return skip(`status_${email.status.toLowerCase()}`);

    // --- 3. Claim ------------------------------------------------------------------
    const claimToken = newId();
    if (!(await emails.claim(emailId, claimToken, now()))) return skip('claim_lost');

    const fail = async (code: string, reason: string): Promise<never> => {
      await emails.markFailed(emailId, claimToken, { failedAt: now(), code, reason });
      log.error({ event: 'EMAIL_FAILED', failureCode: code, reason, attempt });
      // Unrecoverable: BullMQ moves the job to "failed" and does not retry it.
      throw new UnrecoverableError(reason);
    };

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
          // PROCESSING, which recovery treats as "do not resend" (Task 8.4).
          log.error({
            event: 'EMAIL_AMBIGUOUS',
            reason: 'sent_but_not_recorded',
            messageId: result.messageId,
            err: error,
          });
          throw new UnrecoverableError('The email was sent but its status could not be recorded.');
        }
        await sleep(delay);
      }
    }

    log.info({ event: 'EMAIL_SENT', messageId: result.messageId, attempt });
    return { outcome: 'sent', messageId: result.messageId };
  };
}
