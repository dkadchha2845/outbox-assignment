import type { Database } from '../../db/client.js';
import { databaseErrorKind } from '../../db/errors.js';
import type { SlackAlertStatus } from '../../generated/prisma/client.js';

/**
 * The record of a sender reaching its limit in a window: one row per sender
 * per window, enforced by a unique constraint. It is the durable part of
 * "one alert per sender per window". Redis may forget that an alert was
 * raised and a queue may deliver a job twice; this table will not accept a
 * second row.
 */
export interface RateLimitEventInput {
  userId: string;
  senderId: string;
  windowStart: Date;
  windowEnd: Date;
  /** The limit that was reached. */
  hourlyLimit: number;
  /** Emails of this sender planned for this window and still waiting. */
  deferredCount: number;
}

export interface RateLimitEventRepository {
  /**
   * Records the event, or finds the record if there already is one, and says
   * which of the two happened. Any status but `PENDING` means the alert has
   * been dealt with already. `PENDING` on a record that was already there
   * means somebody started on it and has not finished. The count returned is
   * the one on the record: what was counted when the limit was reached, not
   * what a later try of the alert would count.
   */
  open(input: RateLimitEventInput): Promise<{
    id: string;
    slackStatus: SlackAlertStatus;
    deferredCount: number;
    created: boolean;
  }>;
  /** Records what became of the alert. */
  finish(
    id: string,
    status: Exclude<SlackAlertStatus, 'PENDING'>,
    error?: string | null,
  ): Promise<void>;
}

export function createRateLimitEventRepository(db: Database): RateLimitEventRepository {
  const existing = (senderId: string, windowStart: Date) =>
    db.rateLimitEvent.findUnique({
      where: { senderId_windowStart: { senderId, windowStart } },
      select: { id: true, slackStatus: true, deferredCount: true },
    });

  return {
    async open(input) {
      try {
        const created = await db.rateLimitEvent.create({
          data: input,
          select: { id: true, slackStatus: true, deferredCount: true },
        });
        return { ...created, created: true };
      } catch (error) {
        // Someone recorded this window first. That is the expected way to lose.
        if (databaseErrorKind(error) !== 'unique') throw error;
        const found = await existing(input.senderId, input.windowStart);
        if (!found) throw error;
        return { ...found, created: false };
      }
    },

    async finish(id, status, error = null) {
      await db.rateLimitEvent.update({
        where: { id },
        data: { slackStatus: status, slackError: error },
      });
    },
  };
}
