import { createHash, randomUUID } from 'node:crypto';
import type { Config } from '../../config/index.js';
import { databaseErrorKind, violatedConstraint } from '../../db/errors.js';
import type { EmailCampaign } from '../../generated/prisma/client.js';
import { AppError, notFound, serviceUnavailable, validationError } from '../../lib/errors.js';
import type { AppLogger } from '../../lib/logger.js';
import type { EmailEnqueuer } from '../../queues/enqueue.js';
import type { SearchIndexJobs } from '../../queues/search-index.js';
import { senderLimits } from '../rate-limit/effective-limits.js';
import { classifyRecipients } from '../recipients/validator.js';
import type { SenderRepository } from '../senders/sender.repository.js';
import type { CampaignRepository } from './campaign.repository.js';
import { cleanBody } from './html.js';
import { planCampaign } from './planner.js';

/** A schedule request after the HTTP layer has checked its shape. */
export interface ScheduleInput {
  senderId: string;
  subject: string;
  bodyHtml: string;
  recipients: string[];
  /** Null means "start now". */
  startAt: Date | null;
  delaySeconds: number;
  hourlyLimit: number;
}

/** See docs/API_SPEC.md, section 6. */
export interface ScheduleResult {
  campaignId: string;
  scheduledCount: number;
  duplicatesRemoved: number;
  firstSendAt: string;
  /** Planned time of the last email, before any rate limiting at send time. */
  lastPlannedSendAt: string;
  effective: { delayMs: number; hourlyLimit: number };
  /** True when this request repeated an earlier one and nothing new was created. */
  replayed: boolean;
}

export interface ScheduleService {
  schedule(
    userId: string,
    input: ScheduleInput,
    context: { idempotencyKey: string | null; ip: string | null },
  ): Promise<ScheduleResult>;
}

/** A start time this far in the past is taken as "now": clocks differ, and requests take time. */
const PAST_TOLERANCE_MS = 60_000;
const MAX_AHEAD_MS = 365 * 24 * 60 * 60 * 1000;
/** How many bad addresses are listed in an error. The rest are counted. */
const REPORTED_INVALID = 50;

const IDEMPOTENCY_CONSTRAINT = 'email_campaigns_user_id_idempotency_key_key';

export function createScheduleService(deps: {
  config: Config;
  senders: SenderRepository;
  campaigns: CampaignRepository;
  enqueuer: EmailEnqueuer;
  /** Told when a campaign has been stored, so that its emails become searchable. */
  searchIndex: SearchIndexJobs;
  logger: AppLogger;
  now?: () => Date;
}): ScheduleService {
  const { config, senders, campaigns, enqueuer, logger } = deps;
  const now = deps.now ?? (() => new Date());

  const toResult = (
    campaign: EmailCampaign,
    duplicatesRemoved: number,
    replayed: boolean,
  ): ScheduleResult => ({
    campaignId: campaign.id,
    scheduledCount: campaign.totalRecipients,
    duplicatesRemoved,
    firstSendAt: campaign.startAt.toISOString(),
    lastPlannedSendAt: new Date(
      campaign.startAt.getTime() + (campaign.totalRecipients - 1) * campaign.delayMs,
    ).toISOString(),
    effective: { delayMs: campaign.delayMs, hourlyLimit: campaign.hourlyLimit },
    replayed,
  });

  /**
   * Gives a stored campaign's emails their delayed queue jobs.
   *
   * The campaign is already committed when this runs. If Redis cannot be
   * reached, the request fails with 503 and the emails stay stored without
   * jobs; retrying the request (or the next API start) enqueues them. Nothing
   * is lost and nothing can be scheduled twice.
   */
  const enqueue = async (campaignId: string): Promise<void> => {
    try {
      await enqueuer.enqueuePending({ campaignId });
    } catch (error) {
      throw serviceUnavailable(
        'QUEUE_UNAVAILABLE',
        'Your emails are saved but could not be queued right now. ' +
          'Retry in a moment: nothing will be scheduled twice.',
        error,
      );
    }

    // Search comes last and is allowed to fail. The emails are stored and
    // queued; whether they can be searched yet has no bearing on the answer
    // to this request. One job for the whole campaign, whose ID makes a
    // repeated request add nothing.
    try {
      await deps.searchIndex.campaignScheduled(campaignId);
    } catch (error) {
      logger.warn({
        event: 'ELASTICSEARCH_INDEX_FAILED',
        reason: 'could_not_enqueue',
        campaignId,
        err: error,
      });
    }
  };

  /**
   * The answer for a request whose idempotency key has been used before: the
   * original result if it is the same request, a conflict if it is not.
   *
   * A retry is also the moment to finish what the original could not: if that
   * request stored the campaign but failed to enqueue it, this does.
   */
  const replayOf = async (
    existing: EmailCampaign,
    requestHash: string,
    duplicatesRemoved: number,
  ): Promise<ScheduleResult> => {
    if (existing.requestHash !== requestHash) {
      throw new AppError(
        409,
        'IDEMPOTENCY_KEY_REUSED',
        'This Idempotency-Key was already used for a different request.',
      );
    }
    await enqueue(existing.id);
    return toResult(existing, duplicatesRemoved, true);
  };

  return {
    async schedule(userId, input, context) {
      // --- 1. Recipients: the backend decides what is valid, not the browser ------
      const { valid, invalid, duplicates } = classifyRecipients(
        input.recipients.map((value, index) => ({ row: index, value })),
      );

      if (invalid.length > 0) {
        const more = invalid.length - REPORTED_INVALID;
        throw new AppError(
          422,
          'INVALID_RECIPIENTS',
          `${invalid.length} of the recipients ${invalid.length === 1 ? 'is not a valid email address' : 'are not valid email addresses'}.` +
            (more > 0 ? ` The first ${REPORTED_INVALID} are listed.` : ''),
          {
            details: invalid.slice(0, REPORTED_INVALID).map((entry) => ({
              path: `body.recipients.${entry.row}`,
              message: `"${entry.value}" is not a valid email address`,
            })),
          },
        );
      }
      if (valid.length > config.limits.maxRecipientsPerCampaign) {
        throw new AppError(
          422,
          'TOO_MANY_RECIPIENTS',
          `One campaign can have at most ${config.limits.maxRecipientsPerCampaign.toLocaleString('en-US')} recipients; this one has ${valid.length.toLocaleString('en-US')}.`,
        );
      }

      const delayMs = Math.round(input.delaySeconds * 1000);

      // --- 2. Idempotency -----------------------------------------------------------
      // Checked before anything that depends on the clock or on current state,
      // so that repeating a request always gets the original answer, even
      // minutes later, when its start time has passed.
      const requestHash = createHash('sha256')
        .update(
          JSON.stringify([
            input.senderId,
            input.subject,
            input.bodyHtml,
            valid,
            input.startAt?.toISOString() ?? null,
            delayMs,
            input.hourlyLimit,
          ]),
        )
        .digest('hex');

      // Without a key from the client there is nothing to recognize a retry by;
      // a fresh one makes this request unique.
      const idempotencyKey = context.idempotencyKey ?? `auto-${randomUUID()}`;

      const earlier = await campaigns.findByIdempotencyKey(userId, idempotencyKey);
      if (earlier) return replayOf(earlier, requestHash, duplicates.length);

      // --- 3. Sender and its limits -------------------------------------------------
      const sender = await senders.find(userId, input.senderId);
      if (!sender) throw notFound('Sender');

      const problems = [];
      if (!sender.isActive) {
        problems.push({ path: 'body.senderId', message: 'This sender is inactive' });
      }
      const limits = senderLimits(config.sending, sender);
      if (delayMs < limits.minDelayMs) {
        problems.push({
          path: 'body.delaySeconds',
          message: `must be at least ${limits.minDelayMs / 1000} seconds for this sender`,
        });
      }
      if (input.hourlyLimit > limits.hourlyLimit) {
        problems.push({
          path: 'body.hourlyLimit',
          message: `must be at most ${limits.hourlyLimit} for this sender`,
        });
      }

      // --- 4. Start time ------------------------------------------------------------
      const current = now();
      let startAt = input.startAt ?? current;
      if (startAt.getTime() < current.getTime() - PAST_TOLERANCE_MS) {
        problems.push({ path: 'body.startAt', message: 'must not be in the past' });
      } else if (startAt.getTime() > current.getTime() + MAX_AHEAD_MS) {
        problems.push({ path: 'body.startAt', message: 'must be within one year from now' });
      } else if (startAt < current) {
        startAt = current;
      }

      // --- 5. Body ------------------------------------------------------------------
      const body = cleanBody(input.bodyHtml);
      if (body.text === '') {
        problems.push({ path: 'body.bodyHtml', message: 'must contain some visible text' });
      }

      if (problems.length > 0) throw validationError(problems);

      // --- 6. Store -----------------------------------------------------------------
      let stored: EmailCampaign;
      try {
        const { campaign } = await campaigns.createWithEmails(
          {
            userId,
            senderId: sender.id,
            subject: input.subject,
            bodyHtml: body.html,
            bodyText: body.text,
            startAt,
            delayMs,
            hourlyLimit: input.hourlyLimit,
            idempotencyKey,
            requestHash,
            emails: planCampaign({ startAt, delayMs, recipients: valid }),
          },
          { ip: context.ip },
        );

        logger.info({
          event: 'CAMPAIGN_SCHEDULED',
          campaignId: campaign.id,
          senderId: sender.id,
          userId,
          emails: campaign.totalRecipients,
        });

        stored = campaign;
      } catch (error) {
        // The same request arrived twice at the same moment (a double click).
        // Both passed the lookup above; the unique constraint let one insert
        // through. This one lost, so it answers as a replay of the winner.
        if (
          databaseErrorKind(error) === 'unique' &&
          violatedConstraint(error) === IDEMPOTENCY_CONSTRAINT
        ) {
          const winner = await campaigns.findByIdempotencyKey(userId, idempotencyKey);
          if (winner) {
            // Worth a line: it is the one moment the constraint, and not the
            // lookup, is what kept a campaign from being scheduled twice.
            logger.info({ event: 'CAMPAIGN_DUPLICATE_REQUEST', campaignId: winner.id, userId });
            return replayOf(winner, requestHash, duplicates.length);
          }
        }
        throw error;
      }

      // --- 7. Enqueue ---------------------------------------------------------------
      // After the commit, never before it: a job must not be able to run
      // before its email row is visible, and a failed commit must not leave
      // jobs behind for emails that do not exist.
      await enqueue(stored.id);

      return toResult(stored, duplicates.length, false);
    },
  };
}
