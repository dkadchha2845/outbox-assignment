import type { AppLogger } from '../lib/logger.js';
import type { EmailRepository } from '../modules/emails/email.repository.js';
import type { ReleaseLog } from '../modules/rate-limit/limiter.js';
import type { RateLimitEventRepository } from '../modules/rate-limit/rate-limit-event.repository.js';
import { rateLimitAlertMessage } from '../modules/slack/alert.js';
import type { SlackClient } from '../modules/slack/client.js';
import type { SlackRepository } from '../modules/slack/slack.repository.js';
import type { NotificationJobResult, RateLimitAlertJob } from '../queues/notifications.js';
import { deferJob } from './defer.js';

/**
 * What happens when a `rate-limit-alert` job runs. See docs/SLACK.md, section 5.
 *
 *   1. Record the event: this sender reached its limit in this window. There
 *      can be one such record per sender per window. If it is already there
 *      and already dealt with, or another job is dealing with it, stop.
 *   2. Look up the user's Slack connection, now, in the database. If there is
 *      none, or Slack has revoked it, note that the alert was skipped and stop.
 *   3. Post the message.
 *   4. Record what happened.
 *
 * The connection is read on every alert and never cached, so a user who
 * connects, disconnects, or changes channel is taken at their word from the
 * very next alert, with nothing restarted.
 *
 * Nothing here can touch an email. The email that caused the alert was sent
 * by another worker from another queue, and neither waits for the other.
 */

/** How many times a job may be told by Slack to come back later before it gives up. */
export const MAX_RATE_LIMIT_WAITS = 5;
/** The longest wait Slack may ask for that is honored as asked. */
const MAX_RETRY_AFTER_MS = 5 * 60_000;

export interface NotificationProcessorDependencies {
  events: RateLimitEventRepository;
  emails: Pick<EmailRepository, 'countScheduledBefore'>;
  /** Which emails the limiter released in a window. */
  released: ReleaseLog;
  connections: SlackRepository;
  /** Looks up the address of the sender the alert is about. */
  senderEmail: (userId: string, senderId: string) => Promise<string | null>;
  /** Null when Slack credentials are not configured: nobody can be connected. */
  slack: SlackClient | null;
  logger: AppLogger;
  now?: () => Date;
}

export type NotificationProcessor = (
  job: RateLimitAlertJob,
  token?: string,
) => Promise<NotificationJobResult>;

export function createNotificationProcessor(
  deps: NotificationProcessorDependencies,
): NotificationProcessor {
  const { events, connections, slack } = deps;
  const now = deps.now ?? (() => new Date());

  return async function processRateLimitAlert(job, token) {
    const { userId, senderId, emailId, limit } = job.data;
    const windowStart = new Date(job.data.windowStart);
    const windowEnd = new Date(job.data.windowEnd);
    const log = deps.logger.child({
      userId,
      senderId,
      jobId: job.id,
      windowStart: windowStart.toISOString(),
    });

    // --- 1. Record the event ---------------------------------------------------------
    // How many emails wanted this window and did not get it: still scheduled,
    // due before the window ends, and not among the ones the window released.
    // The last part matters. With several workers, a released email is still
    // "scheduled" in the database for the instant before its worker claims
    // it, and would be counted as held back while it is being sent.
    const released = await deps.released.releasedIn(senderId, job.data.windowStart);
    const event = await events.open({
      userId,
      senderId,
      windowStart,
      windowEnd,
      hourlyLimit: limit,
      deferredCount: await deps.emails.countScheduledBefore(senderId, windowEnd, [
        emailId,
        ...released,
      ]),
    });
    // The number on the record, so that a later try says what the first counted.
    const { deferredCount } = event;
    // Anything but PENDING means this window's alert has been dealt with.
    if (event.slackStatus !== 'PENDING') {
      return { outcome: 'already_handled', detail: event.slackStatus };
    }
    // A PENDING record that was already there is either an earlier try of this
    // same job, which carries on with it, or the work of another job for the
    // same window that is posting it right now. A job running for the first
    // time cannot be its own earlier try.
    if (!event.created && job.attemptsStarted <= 1) {
      return { outcome: 'already_handled', detail: 'in_progress' };
    }

    const skip = async (detail: string): Promise<NotificationJobResult> => {
      await events.finish(event.id, 'SKIPPED_NOT_CONNECTED');
      log.info({ event: 'SLACK_ALERT_SKIPPED', reason: detail });
      return { outcome: 'skipped', detail };
    };
    const fail = async (detail: string): Promise<NotificationJobResult> => {
      await events.finish(event.id, 'FAILED', detail);
      log.error({ event: 'SLACK_ALERT_FAILED', reason: detail });
      return { outcome: 'failed', detail };
    };

    // --- 2. The connection, as it is right now ------------------------------------------
    if (!slack) return skip('slack_not_configured');
    let secrets;
    try {
      secrets = await connections.readSecrets(userId);
    } catch {
      // The stored address cannot be decrypted. Nothing can be posted with it.
      await connections.noteError(userId, 'stored_webhook_unreadable');
      return fail('stored_webhook_unreadable');
    }
    if (!secrets) return skip('not_connected');
    if (secrets.status !== 'ACTIVE') return skip(`connection_${secrets.status.toLowerCase()}`);

    const senderEmail = await deps.senderEmail(userId, senderId);
    if (!senderEmail) return skip('sender_gone');

    // --- 3. Post ---------------------------------------------------------------------
    const outcome = await slack.postWebhook(
      secrets.webhookUrl,
      rateLimitAlertMessage({ senderEmail, limit, windowStart, windowEnd, deferredCount }),
    );

    // --- 4. Record ---------------------------------------------------------------------
    switch (outcome.kind) {
      case 'sent':
        await events.finish(event.id, 'SENT');
        await connections.markNotified(userId, now());
        log.info({ event: 'SLACK_ALERT_SENT', deferredCount, limit });
        return { outcome: 'sent' };

      case 'revoked':
        // The webhook is gone: removed, channel archived, app uninstalled.
        // Trying again cannot help. The user is shown "reconnect".
        await connections.markRevoked(userId, outcome.detail);
        return fail(outcome.detail);

      case 'rejected':
        // Slack refused this message. The connection may be perfectly good.
        await connections.noteError(userId, outcome.detail);
        return fail(outcome.detail);

      case 'retry': {
        // Slack asked for a pause. Honor it as a delayed job, which uses up
        // no attempt, but not for ever.
        if (outcome.retryAfterMs !== null && token && job.attemptsStarted <= MAX_RATE_LIMIT_WAITS) {
          log.warn({ event: 'SLACK_ALERT_FAILED', reason: outcome.detail, retrying: true });
          return deferJob(
            job,
            token,
            Date.now() + Math.min(outcome.retryAfterMs, MAX_RETRY_AFTER_MS),
          );
        }
        // Slack is down or unreachable. BullMQ tries again with a backoff;
        // after the last try the failure is recorded and the job ends.
        const attemptsAllowed = job.opts.attempts ?? 1;
        if (job.attemptsMade + 1 >= attemptsAllowed) {
          await connections.noteError(userId, outcome.detail);
          return fail(`${outcome.detail} (after ${job.attemptsMade + 1} attempts)`);
        }
        log.warn({ event: 'SLACK_ALERT_FAILED', reason: outcome.detail, retrying: true });
        throw new Error(outcome.detail);
      }
    }
  };
}
