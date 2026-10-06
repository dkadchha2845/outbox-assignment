/**
 * Planning: when each email of a campaign is meant to go out.
 *
 *   email i  →  startAt + i × delay          (i counts from zero)
 *
 * This is a pure function: no clock, no database, no queue. It gives the
 * emails their order and their spacing. It deliberately does not apply the
 * hourly limit: that is enforced when emails are actually sent, by the
 * rate limiter, which is also the only place that can account for other
 * campaigns on the same sender. See docs/RATE_LIMITING.md, section 4.
 */

export interface PlannedEmail {
  recipient: string;
  /** Position within the campaign, from zero. */
  sequence: number;
  scheduledAt: Date;
}

export function planSendTimes(startAt: Date, delayMs: number, count: number): Date[] {
  if (!Number.isInteger(count) || count < 0) throw new RangeError('count must be a whole number');
  if (!Number.isInteger(delayMs) || delayMs < 0) {
    throw new RangeError('delayMs must be a whole number of milliseconds');
  }

  const start = startAt.getTime();
  if (Number.isNaN(start)) throw new RangeError('startAt is not a valid date');

  return Array.from({ length: count }, (_unused, index) => new Date(start + index * delayMs));
}

export function planCampaign(input: {
  startAt: Date;
  delayMs: number;
  recipients: readonly string[];
}): PlannedEmail[] {
  const times = planSendTimes(input.startAt, input.delayMs, input.recipients.length);
  return input.recipients.map((recipient, sequence) => ({
    recipient,
    sequence,
    scheduledAt: times[sequence] as Date,
  }));
}
