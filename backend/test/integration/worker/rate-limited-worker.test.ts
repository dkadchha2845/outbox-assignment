import { beforeEach, describe, expect, it } from 'vitest';
import { createEmailRepository } from '../../../src/modules/emails/email.repository.js';
import type { AcquireRequest, SendLimiter } from '../../../src/modules/rate-limit/limiter.js';
import { createEmailEnqueuer } from '../../../src/queues/enqueue.js';
import { emailJobId } from '../../../src/queues/names.js';
import { useTestDatabase } from '../../helpers/db.js';
import { createCampaign, createEmail, createSender } from '../../helpers/factories.js';
import { useTestLimiters } from '../../helpers/limiter.js';
import { captureLogs } from '../../helpers/logs.js';
import { useTestQueue, waitFor } from '../../helpers/queue.js';
import { useTestRedis } from '../../helpers/redis.js';
import { recordingTransport, transient } from '../../helpers/transport.js';
import { useTestWorkers } from '../../helpers/worker.js';

/**
 * The worker with the real limiter: real queue, real Redis, real Lua script.
 * Only the mail transport is a recording one, so that what was sent, and when,
 * can be read back.
 *
 * Times that matter are the limiter's own, taken from the `releasedAt` it
 * reports for each send (Redis's clock), not from this process's clock.
 */

const HOUR_MS = 3_600_000;
/** The system's bounds in these tests: a sender or campaign can only be stricter. */
const SYSTEM = { maxPerWindow: 200, minDelayMs: 0 };

describe('the worker and the limiter', () => {
  const db = useTestDatabase();
  useTestRedis();
  const { queue } = useTestQueue({ attempts: 3, backoffMs: 40 });
  const logs = captureLogs();
  const emails = createEmailRepository(db);
  const enqueuer = createEmailEnqueuer({ queue, emails });
  const workers = useTestWorkers({ db, logger: logs.logger });
  const limiters = useTestLimiters();

  beforeEach(() => {
    logs.clear();
  });

  const start = (
    options: {
      transport?: ReturnType<typeof recordingTransport>;
      concurrency?: number;
      windowMs?: number;
      limiter?: SendLimiter;
      system?: typeof SYSTEM;
    } = {},
  ) => {
    const transport = options.transport ?? recordingTransport();
    return workers
      .start({
        transport,
        concurrency: options.concurrency ?? 5,
        limiter: options.limiter ?? limiters.create({ windowMs: options.windowMs ?? HOUR_MS }),
        sendingLimits: options.system ?? SYSTEM,
      })
      .then(() => transport);
  };

  /** Due emails of one campaign, with their queue jobs. */
  const dueCampaign = async (
    count: number,
    fields: { delayMs?: number; hourlyLimit?: number; senderId?: string } = {},
  ) => {
    const campaign = await createCampaign(db, { delayMs: 0, hourlyLimit: 200, ...fields });
    const created = [];
    for (let sequence = 0; sequence < count; sequence += 1) {
      created.push(
        await createEmail(db, {
          campaignId: campaign.id,
          sequence,
          recipient: `lead-${sequence}-${campaign.id.slice(0, 8)}@example.com`,
          scheduledAt: new Date(Date.now() - 1000),
        }),
      );
    }
    await enqueuer.enqueuePending();
    return { campaign, emails: created };
  };

  const allSent = (count: number, timeoutMs = 15_000) =>
    waitFor(async () => (await db.email.count({ where: { status: 'SENT' } })) === count, {
      timeoutMs,
      what: `${count} emails to be sent`,
    });

  /** When each send was released, on the limiter's clock, in order. */
  const releaseTimes = () =>
    logs
      .byEvent('EMAIL_SEND_RELEASED')
      .map((line) => line.releasedAt as number)
      .sort((a, b) => a - b);
  const gaps = (times: number[]) => times.slice(1).map((time, i) => time - (times[i] ?? 0));

  describe('the gap', () => {
    it("sends a sender's emails at least the campaign delay apart, though all were due together", async () => {
      await dueCampaign(6, { delayMs: 300 });

      const transport = await start();
      await allSent(6);

      expect(transport.sends).toHaveLength(6);
      expect(Math.min(...gaps(releaseTimes()))).toBeGreaterThanOrEqual(300);
      // And the transport really was handed them that far apart, give or take scheduling.
      const handedOver = transport.sends.map((send) => send.at).sort((a, b) => a - b);
      expect(Math.min(...gaps(handedOver))).toBeGreaterThan(250);
    });

    it("uses the strictest of the system minimum, the sender's delay, and the campaign's", async () => {
      const asked: AcquireRequest[] = [];
      const real = limiters.create({ windowMs: HOUR_MS });
      const watching: SendLimiter = {
        acquire(request) {
          asked.push(request);
          return real.acquire(request);
        },
      };
      const slowSender = await createSender(db, { minDelayMs: 700, hourlyLimit: 50 });
      await dueCampaign(1, { delayMs: 100, hourlyLimit: 120, senderId: slowSender.id });
      await dueCampaign(1, { delayMs: 900, hourlyLimit: 20 });
      await dueCampaign(1, { delayMs: 0, hourlyLimit: 1_000_000 });

      await start({ limiter: watching, system: { maxPerWindow: 150, minDelayMs: 250 } });
      await allSent(3);

      const requested = asked.map(({ limit, gapMs }) => ({ limit, gapMs }));
      // The sender is stricter than its campaign and the system.
      expect(requested).toContainEqual({ limit: 50, gapMs: 700 });
      // The campaign is stricter than the system.
      expect(requested).toContainEqual({ limit: 20, gapMs: 900 });
      // A campaign cannot loosen the system's bounds.
      expect(requested).toContainEqual({ limit: 150, gapMs: 250 });
    });

    it('paces each sender separately', async () => {
      const first = await dueCampaign(3, { delayMs: 400 });
      const second = await dueCampaign(3, { delayMs: 400 });

      await start();
      await allSent(6);

      // Six sends in the time three take: the two senders did not wait for each other.
      const times = releaseTimes();
      expect((times.at(-1) ?? 0) - (times[0] ?? 0)).toBeLessThan(1300);
      for (const { campaign } of [first, second]) {
        const own = logs
          .byEvent('EMAIL_SEND_RELEASED')
          .filter((line) => line.campaignId === campaign.id)
          .map((line) => line.releasedAt as number)
          .sort((a, b) => a - b);
        expect(Math.min(...gaps(own))).toBeGreaterThanOrEqual(400);
      }
    });
  });

  describe('waiting for a place', () => {
    it('happens in the delayed set, not in the worker: a waiting email holds no worker slot', async () => {
      // One slot only. The first sender's second email must wait three seconds.
      const slow = await dueCampaign(2, { delayMs: 3000 });
      const transport = await start({ concurrency: 1 });
      const second = slow.emails[1];
      if (!second) throw new Error('no second email');
      await waitFor(async () => (await queue.getJobState(emailJobId(second.id))) === 'delayed', {
        what: 'the second email to be told to wait',
      });

      // Another sender's email arrives. The only worker slot must be free for it.
      const other = await dueCampaign(1);
      const sent = await waitFor(async () => {
        const row = await db.email.findUniqueOrThrow({ where: { id: other.emails[0]?.id ?? '' } });
        return row.status === 'SENT' ? row : null;
      });

      expect(sent.status).toBe('SENT');
      expect((await db.email.findUniqueOrThrow({ where: { id: second.id } })).status).toBe(
        'SCHEDULED',
      );
      expect(await queue.getJobCounts('active', 'delayed')).toEqual({ active: 0, delayed: 1 });
      expect(transport.sends).toHaveLength(2);
    });

    it('is not a failure and uses up no attempt', async () => {
      const { emails: created } = await dueCampaign(3, { delayMs: 600 });

      await start();
      await allSent(3);

      for (const email of created) {
        expect(await db.email.findUniqueOrThrow({ where: { id: email.id } })).toMatchObject({
          status: 'SENT',
          attemptCount: 1,
          failureReason: null,
        });
        const job = await queue.getJob(emailJobId(email.id));
        expect(job?.attemptsMade).toBe(1);
      }
      expect(logs.byEvent('EMAIL_RETRY_SCHEDULED')).toEqual([]);
      // Two of the three were told to wait, and said so.
      const waits = logs.byEvent('EMAIL_RATE_LIMITED');
      expect(waits.length).toBeGreaterThanOrEqual(2);
      // Pacing is not rescheduling: the window had room, so no row was marked as deferred.
      expect(logs.byEvent('EMAIL_RESCHEDULED')).toEqual([]);
      expect(await db.email.count({ where: { deferredUntil: { not: null } } })).toBe(0);
    });

    it('leaves the email exactly as it was while it waits', async () => {
      const { emails: created } = await dueCampaign(2, { delayMs: 2500 });
      await start();
      const second = created[1];
      if (!second) throw new Error('no second email');
      await waitFor(async () => (await queue.getJobState(emailJobId(second.id))) === 'delayed');

      // Not claimed, not counted as an attempt, not failed: only its job moved.
      expect(await db.email.findUniqueOrThrow({ where: { id: second.id } })).toMatchObject({
        status: 'SCHEDULED',
        attemptCount: 0,
        claimToken: null,
        processingStartedAt: null,
        failureReason: null,
        version: second.version,
      });
    });
  });

  describe('the limit per window', () => {
    it("sends no more than the campaign's limit in a window and the rest in the next", async () => {
      await dueCampaign(5, { hourlyLimit: 3 });

      await start({ windowMs: 1500 });
      await allSent(5);

      const perWindow = new Map<number, number>();
      for (const line of logs.byEvent('EMAIL_SEND_RELEASED')) {
        const windowStart = line.windowStart as number;
        perWindow.set(windowStart, (perWindow.get(windowStart) ?? 0) + 1);
      }
      const counts = [...perWindow.entries()].sort(([a], [b]) => a - b).map(([, n]) => n);
      expect(Math.max(...counts)).toBeLessThanOrEqual(3);
      expect(counts.reduce((sum, n) => sum + n, 0)).toBe(5);
    });

    it('says once that the limit was reached, naming the sender', async () => {
      const { campaign } = await dueCampaign(4, { hourlyLimit: 4 });

      await start();
      await allSent(4);

      expect(logs.byEvent('SENDER_LIMIT_REACHED')).toMatchObject([
        { senderId: campaign.senderId, limit: 4, level: 'warn' },
      ]);
    });

    it('counts a retried attempt as another send: the mail server saw both', async () => {
      const transport = recordingTransport();
      transport.failNext(transient('421 4.7.0 Try again later'));
      await dueCampaign(1);

      await start({ transport });
      await allSent(1);

      expect(transport.sends).toHaveLength(2);
      const counted = logs.byEvent('EMAIL_SEND_RELEASED').map((line) => line.sentInWindow);
      expect(counted).toEqual([1, 2]);
    });
  });

  describe('emails that will not be sent', () => {
    it("take no place: an inactive sender's email is failed without asking the limiter", async () => {
      const asked: AcquireRequest[] = [];
      const real = limiters.create({ windowMs: HOUR_MS });
      const inactive = await createSender(db, { isActive: false });
      await dueCampaign(1, { senderId: inactive.id });

      await start({
        limiter: {
          acquire(request) {
            asked.push(request);
            return real.acquire(request);
          },
        },
      });
      await waitFor(async () => (await db.email.count({ where: { status: 'FAILED' } })) === 1);

      expect(asked).toEqual([]);
      expect(await db.email.findFirstOrThrow()).toMatchObject({ failureCode: 'SENDER_INACTIVE' });
    });

    it('take no place: an email already sent is skipped without asking the limiter', async () => {
      const asked: AcquireRequest[] = [];
      const real = limiters.create({ windowMs: HOUR_MS });
      const { emails: created } = await dueCampaign(1);
      const email = created[0];
      if (!email) throw new Error('no email');
      await db.email.update({
        where: { id: email.id },
        data: {
          status: 'SENT',
          sentAt: new Date(),
          finalizedAt: new Date(),
          attemptCount: 1,
          messageId: '<x@y>',
        },
      });

      await start({
        limiter: {
          acquire(request) {
            asked.push(request);
            return real.acquire(request);
          },
        },
      });
      await waitFor(async () => (await queue.getJobState(emailJobId(email.id))) === 'completed');

      expect(asked).toEqual([]);
    });
  });

  describe('when the limiter or the database does not answer', () => {
    it("sends nothing without the limiter's answer, and sends once it answers again", async () => {
      const transport = recordingTransport();
      const real = limiters.create({ windowMs: HOUR_MS });
      let down = true;
      const flaky: SendLimiter = {
        acquire: (request) =>
          down ? Promise.reject(new Error('Redis is not answering')) : real.acquire(request),
      };
      const { emails: created } = await dueCampaign(1);
      const email = created[0];
      if (!email) throw new Error('no email');

      await workers.start({ transport, limiter: flaky, sendingLimits: SYSTEM, postponeMs: 100 });
      // Long enough for the three attempts a failing job is allowed to have come and gone.
      await waitFor(() => logs.byEvent('EMAIL_JOB_POSTPONED').length >= 5, {
        what: 'the job to have been postponed several times',
      });

      // No answer means no send. And the email has not been touched or given up on.
      expect(transport.sends).toEqual([]);
      expect(await db.email.findUniqueOrThrow({ where: { id: email.id } })).toMatchObject({
        status: 'SCHEDULED',
        attemptCount: 0,
      });
      expect(await queue.getJobState(emailJobId(email.id))).not.toBe('failed');
      expect(logs.byEvent('EMAIL_JOB_POSTPONED')[0]).toMatchObject({
        dependency: 'limiter',
        emailId: email.id,
        level: 'error',
      });

      down = false;
      await allSent(1);

      expect(transport.sends).toHaveLength(1);
      // None of the email's attempts was spent on the outage.
      expect((await queue.getJob(emailJobId(email.id)))?.attemptsMade).toBe(1);
    });

    it('does not give up on an email when the database is down for longer than its retries would last', async () => {
      const transport = recordingTransport();
      let failuresLeft = 6;
      const flaky = {
        ...emails,
        findForSending: (id: string) => {
          if (failuresLeft > 0) {
            failuresLeft -= 1;
            return Promise.reject(new Error('connection terminated unexpectedly'));
          }
          return emails.findForSending(id);
        },
      };
      const { emails: created } = await dueCampaign(1);
      const email = created[0];
      if (!email) throw new Error('no email');

      // Six failures, twice what a job's three attempts would survive.
      await workers.start({ transport, emails: flaky, postponeMs: 60 });
      await allSent(1);

      expect(transport.sends).toHaveLength(1);
      expect(logs.byEvent('EMAIL_JOB_POSTPONED')).toHaveLength(6);
      expect(await db.email.findUniqueOrThrow({ where: { id: email.id } })).toMatchObject({
        status: 'SENT',
        attemptCount: 1,
      });
    });

    it('tries again when the claim itself could not be written', async () => {
      const transport = recordingTransport();
      let failuresLeft = 2;
      const flaky = {
        ...emails,
        claim: (...args: Parameters<typeof emails.claim>) => {
          if (failuresLeft > 0) {
            failuresLeft -= 1;
            return Promise.reject(new Error('connection terminated unexpectedly'));
          }
          return emails.claim(...args);
        },
      };
      await dueCampaign(1);

      await workers.start({ transport, emails: flaky, postponeMs: 60 });
      await allSent(1);

      expect(transport.sends).toHaveLength(1);
      expect(await db.email.findFirstOrThrow()).toMatchObject({ status: 'SENT', attemptCount: 1 });
    });
  });
});
