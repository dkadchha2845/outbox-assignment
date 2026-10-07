import { beforeEach, describe, expect, it } from 'vitest';
import { createEmailRepository } from '../../../src/modules/emails/email.repository.js';
import { createEmailEnqueuer } from '../../../src/queues/enqueue.js';
import { useTestDatabase } from '../../helpers/db.js';
import { createCampaign, createEmail } from '../../helpers/factories.js';
import { useTestLimiters } from '../../helpers/limiter.js';
import { captureLogs } from '../../helpers/logs.js';
import { useTestQueue, waitFor } from '../../helpers/queue.js';
import { useTestRedis } from '../../helpers/redis.js';
import { recordingTransport } from '../../helpers/transport.js';
import { useTestWorkers } from '../../helpers/worker.js';

/**
 * Does a campaign's send order follow the order it was scheduled in?
 *
 * Measured, not assumed. Each test records the position every email was sent
 * in against the position it was scheduled in, and reports the largest
 * difference: the "displacement". Zero means the order was kept exactly.
 *
 * Real queue, real workers, real limiter. Send order is the order of the
 * limiter's release times (Redis's clock). Each test prints what it measured
 * (Vitest shows it when run with `--silent=false`), and the figures in
 * docs/RATE_LIMITING.md, section 9, come from those lines.
 */

const WINDOW_MS = 1500;
const SYSTEM = { maxPerWindow: 1000, minDelayMs: 0 };

describe('send order against schedule order', () => {
  const db = useTestDatabase();
  useTestRedis();
  const { queue } = useTestQueue();
  const logs = captureLogs();
  const enqueuer = createEmailEnqueuer({ queue, emails: createEmailRepository(db) });
  const workers = useTestWorkers({ db, logger: logs.logger });
  const limiters = useTestLimiters();

  beforeEach(() => {
    logs.clear();
  });

  const startWorkers = async (count: number, concurrency: number) => {
    for (let i = 0; i < count; i += 1) {
      await workers.start({
        transport: recordingTransport(),
        concurrency,
        limiter: limiters.create({ windowMs: WINDOW_MS }),
        sendingLimits: SYSTEM,
      });
    }
  };

  /**
   * One campaign. `due: 'together'` is a backlog: every email is already
   * overdue when the workers see it. `due: 'as planned'` is normal running:
   * each email becomes due one gap after the one before.
   */
  const campaignOf = async (
    count: number,
    options: { delayMs: number; hourlyLimit: number; due: 'together' | 'as planned' },
  ) => {
    const campaign = await createCampaign(db, {
      delayMs: options.delayMs,
      hourlyLimit: options.hourlyLimit,
    });
    const startAt = Date.now() + 300;
    const sequenceOf = new Map<string, number>();
    for (let sequence = 0; sequence < count; sequence += 1) {
      const email = await createEmail(db, {
        campaignId: campaign.id,
        sequence,
        scheduledAt:
          options.due === 'together'
            ? new Date(Date.now() - 5000)
            : new Date(startAt + sequence * options.delayMs),
      });
      sequenceOf.set(email.id, sequence);
    }
    await enqueuer.enqueuePending();
    return sequenceOf;
  };

  /** Waits for every email to be sent, then measures. */
  const measure = async (sequenceOf: Map<string, number>, label: string) => {
    await waitFor(
      async () => (await db.email.count({ where: { status: 'SENT' } })) === sequenceOf.size,
      { timeoutMs: 40_000, what: 'every email to be sent' },
    );
    const released = logs
      .byEvent('EMAIL_SEND_RELEASED')
      .map((line) => ({
        sequence: sequenceOf.get(line.emailId as string) ?? -1,
        releasedAt: line.releasedAt as number,
        windowStart: line.windowStart as number,
      }))
      .sort((a, b) => a.releasedAt - b.releasedAt);

    const order = released.map((release) => release.sequence);
    const displacements = order.map((sequence, position) => Math.abs(position - sequence));
    const windows = [...new Set(released.map((release) => release.windowStart))].sort();
    const result = {
      order,
      maxDisplacement: Math.max(...displacements),
      outOfPlace: displacements.filter((d) => d > 0).length,
      windowsUsed: windows.length,
      /** The window each email was sent in, as an index, in schedule order. */
      windowBySequence: [...released]
        .sort((a, b) => a.sequence - b.sequence)
        .map((release) => windows.indexOf(release.windowStart)),
    };
    console.info(
      `ORDER ${label}: ${sequenceOf.size} emails, ${result.windowsUsed} windows, ` +
        `${result.outOfPlace} out of place, largest displacement ${result.maxDisplacement}`,
    );
    return result;
  };

  const inOrder = (count: number) => Array.from({ length: count }, (_, i) => i);

  describe('one worker, one email at a time', () => {
    it('keeps the order exactly for a backlog, across two window rollovers', async () => {
      await startWorkers(1, 1);
      const campaign = await campaignOf(24, { delayMs: 40, hourlyLimit: 8, due: 'together' });

      const result = await measure(campaign, 'one worker, concurrency 1, backlog');

      expect(result.order).toEqual(inOrder(24));
      expect(result.maxDisplacement).toBe(0);
      // Eight per window at most: the order held across the moves to later windows.
      expect(result.windowsUsed).toBeGreaterThanOrEqual(3);
    });

    it('keeps the order exactly in normal running, across a window rollover', async () => {
      await startWorkers(1, 1);
      const campaign = await campaignOf(14, { delayMs: 100, hourlyLimit: 6, due: 'as planned' });

      const result = await measure(campaign, 'one worker, concurrency 1, as planned');

      expect(result.order).toEqual(inOrder(14));
      expect(result.windowsUsed).toBeGreaterThanOrEqual(3);
    });

    it('with no gap at all, keeps emails in their windows in order, but not within a window', async () => {
      // The limit of this guarantee. With a gap of zero, the emails moved to
      // the next window are all given the same instant, and which of them the
      // queue wakes first is decided by a millisecond of rounding.
      await startWorkers(1, 1);
      const campaign = await campaignOf(18, { delayMs: 0, hourlyLimit: 6, due: 'together' });

      const result = await measure(campaign, 'one worker, concurrency 1, backlog, zero gap');

      // What does hold: no email is sent in an earlier window than one scheduled before it.
      expect(result.windowBySequence).toEqual([...result.windowBySequence].sort((a, b) => a - b));
      expect(result.windowsUsed).toBeGreaterThanOrEqual(3);
      // And so nothing moves further than the size of a window's allowance.
      expect(result.maxDisplacement).toBeLessThan(6);
    });
  });

  describe('three workers, five emails at a time each', () => {
    const TOTAL_CONCURRENCY = 15;

    it('keeps the order in normal running, where each email is due a gap after the last', async () => {
      await startWorkers(3, 5);
      const campaign = await campaignOf(24, { delayMs: 120, hourlyLimit: 8, due: 'as planned' });

      const result = await measure(campaign, 'three workers x 5, as planned');

      // Only one email is due at a time, so fifteen slots have nothing to race
      // over. Measured: exact in eight runs out of eight. (Before the limiter
      // was changed to make a new arrival wait behind an email still on its
      // way, this same test saw emails up to five places off.) The assertion
      // allows one swapped pair, because two neighbours can still change
      // places if one is held up inside its worker for longer than the gap,
      // which here is a short 120 ms; the default minimum is two seconds.
      expect(result.maxDisplacement).toBeLessThanOrEqual(1);
      expect(result.outOfPlace).toBeLessThanOrEqual(2);
    });

    it('for a backlog, moves an email at most about as many places as there are sending slots', async () => {
      await startWorkers(3, 5);
      // Sixty emails, all overdue, taken fifteen at a time by three workers.
      const campaign = await campaignOf(60, { delayMs: 25, hourlyLimit: 20, due: 'together' });

      const result = await measure(campaign, 'three workers x 5, backlog');

      expect(result.windowsUsed).toBeGreaterThanOrEqual(3);
      // Emails are taken from the queue in order, and when all fifteen slots
      // are free at once, which of the first fifteen reaches the limiter first
      // is a race. So an email can end up about as many places off as there
      // are slots. Measured over sixteen runs: 5 to 15. That is typical, not
      // a law: a job that stalls for a moment inside its worker can be
      // overtaken by more. The assertion allows twice the number of slots so
      // that it fails for a real change in behavior and not for a slow moment.
      expect(result.maxDisplacement).toBeLessThanOrEqual(2 * TOTAL_CONCURRENCY);
      // The disorder is at the start. Once the first fifteen are through,
      // slots free up one at a time and the rest follow in order.
      expect(result.outOfPlace).toBeLessThan(40);
      // Every email was sent, once.
      expect([...result.order].sort((a, b) => a - b)).toEqual(inOrder(60));
    }, 60_000);
  });
});
