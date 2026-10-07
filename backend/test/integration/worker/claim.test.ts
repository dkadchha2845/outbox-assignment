import { beforeEach, describe, expect, it } from 'vitest';
import { newId } from '../../../src/lib/ids.js';
import { createEmailRepository } from '../../../src/modules/emails/email.repository.js';
import type { SendEmailJob } from '../../../src/queues/email-queue.js';
import { createEmailEnqueuer } from '../../../src/queues/enqueue.js';
import { emailJobId, SEND_EMAIL_JOB } from '../../../src/queues/names.js';
import { noSearchIndexJobs } from '../../../src/queues/search-index.js';
import { createEmailProcessor } from '../../../src/workers/email-send.processor.js';
import { useTestDatabase } from '../../helpers/db.js';
import { createCampaign, createEmail, failedAt, sentAt } from '../../helpers/factories.js';
import { noLimit } from '../../helpers/limiter.js';
import { captureLogs } from '../../helpers/logs.js';
import { useTestQueue, waitFor } from '../../helpers/queue.js';
import { useTestRedis } from '../../helpers/redis.js';
import { recordingTransport } from '../../helpers/transport.js';
import { useTestWorkers } from '../../helpers/worker.js';

describe('the claim: one email, one send', () => {
  const db = useTestDatabase();
  useTestRedis();
  const { queue } = useTestQueue({ attempts: 3, backoffMs: 40 });
  const logs = captureLogs();
  const emails = createEmailRepository(db);
  const enqueuer = createEmailEnqueuer({ queue, emails });
  const workers = useTestWorkers({ db, logger: logs.logger });

  beforeEach(() => {
    logs.clear();
  });

  /** A job as BullMQ would hand it to the processor. */
  const jobFor = (email: { id: string; campaignId: string; senderId: string; userId: string }) =>
    ({
      id: emailJobId(email.id),
      data: {
        emailId: email.id,
        campaignId: email.campaignId,
        senderId: email.senderId,
        userId: email.userId,
        scheduledAt: new Date().toISOString(),
      },
      attemptsMade: 0,
      opts: { attempts: 3 },
    }) as unknown as SendEmailJob;

  const processorWith = (transport = recordingTransport()) => ({
    transport,
    process: createEmailProcessor({
      emails,
      transport,
      logger: logs.logger,
      claimStaleAfterMs: 70_000,
      limiter: noLimit(),
      sendingLimits: { maxPerWindow: 100_000, minDelayMs: 0 },
      alerts: { limitReached: () => Promise.resolve() },
      searchIndex: noSearchIndexJobs,
    }),
  });
  const row = (id: string) => db.email.findUniqueOrThrow({ where: { id } });

  describe('a job for an email that is not waiting to be sent', () => {
    const NOW = new Date();

    it.each([
      ['already sent', sentAt(NOW), 'status_sent'],
      ['already failed', failedAt(NOW), 'status_failed'],
      ['cancelled', { status: 'CANCELLED' as const, finalizedAt: NOW }, 'status_cancelled'],
      [
        'being sent by another attempt',
        { status: 'PROCESSING' as const, claimToken: newId(), processingStartedAt: NOW },
        'claimed_by_another_attempt',
      ],
    ])('does nothing when the email is %s', async (_label, fields, reason) => {
      const email = await createEmail(db, fields);
      const { process, transport } = processorWith();

      const result = await process(jobFor(email));

      expect(result).toEqual({ outcome: 'skipped', reason });
      expect(transport.sends).toEqual([]);
      expect(await row(email.id)).toEqual(email);
      expect(logs.byEvent('EMAIL_CLAIM_SKIPPED')).toMatchObject([{ emailId: email.id, reason }]);
    });

    it('does nothing when the email no longer exists', async () => {
      const email = await createEmail(db);
      await db.email.delete({ where: { id: email.id } });
      const { process, transport } = processorWith();

      const result = await process(jobFor(email));

      expect(result).toEqual({ outcome: 'skipped', reason: 'email_not_found' });
      expect(transport.sends).toEqual([]);
    });
  });

  describe('the status an email passes through', () => {
    it('is PROCESSING, owned by this attempt, while the message is with the transport', async () => {
      const email = await createEmail(db);
      const { process, transport } = processorWith();
      transport.setDelay(300);

      const running = process(jobFor(email));
      const during = await waitFor(async () => {
        const current = await row(email.id);
        return current.status === 'PROCESSING' ? current : null;
      });
      const result = await running;

      expect(during).toMatchObject({ status: 'PROCESSING', attemptCount: 1, version: 2 });
      expect(during.claimToken).toMatch(/^[0-9a-f-]{36}$/);
      expect(during.processingStartedAt).toBeInstanceOf(Date);
      expect(result.outcome).toBe('sent');
      expect(await row(email.id)).toMatchObject({ status: 'SENT', claimToken: null, version: 3 });
    });

    it('claims before sending: the transport is never reached without the claim', async () => {
      const email = await createEmail(db);
      const transport = recordingTransport();
      const statusSeenByTransport: string[] = [];
      const watching = {
        ...transport,
        send: async (...args: Parameters<typeof transport.send>) => {
          statusSeenByTransport.push((await row(email.id)).status);
          return transport.send(...args);
        },
      };

      await createEmailProcessor({
        emails,
        transport: watching,
        logger: logs.logger,
        claimStaleAfterMs: 70_000,
        limiter: noLimit(),
        sendingLimits: { maxPerWindow: 100_000, minDelayMs: 0 },
        alerts: { limitReached: () => Promise.resolve() },
        searchIndex: noSearchIndexJobs,
      })(jobFor(email));

      expect(statusSeenByTransport).toEqual(['PROCESSING']);
    });
  });

  describe('several attempts at the same email at the same time', () => {
    it('sends once when two processors run together', async () => {
      const email = await createEmail(db);
      const { process, transport } = processorWith();
      transport.setDelay(100);

      const results = await Promise.all([process(jobFor(email)), process(jobFor(email))]);

      expect(transport.sends).toHaveLength(1);
      expect(results.map((result) => result.outcome).sort()).toEqual(['sent', 'skipped']);
      expect(await row(email.id)).toMatchObject({ status: 'SENT', attemptCount: 1 });
    });

    it('sends once when twenty-five run together', async () => {
      const email = await createEmail(db);
      const { process, transport } = processorWith();
      transport.setDelay(50);

      const results = await Promise.all(Array.from({ length: 25 }, () => process(jobFor(email))));

      expect(transport.sends).toHaveLength(1);
      expect(results.filter((result) => result.outcome === 'sent')).toHaveLength(1);
      expect(results.filter((result) => result.outcome === 'skipped')).toHaveLength(24);
      expect(await row(email.id)).toMatchObject({ status: 'SENT', attemptCount: 1 });
    });

    it('sends once when a second job for the same email runs after the first finished', async () => {
      const email = await createEmail(db);
      const { process, transport } = processorWith();

      const first = await process(jobFor(email));
      const second = await process(jobFor(email));

      expect(first.outcome).toBe('sent');
      expect(second).toEqual({ outcome: 'skipped', reason: 'status_sent' });
      expect(transport.sends).toHaveLength(1);
    });
  });

  describe('real workers', () => {
    /**
     * Gives an email extra jobs under other IDs. Deterministic IDs make this
     * impossible in normal operation; the test does it on purpose, to show
     * that even if the queue held duplicates the database would still allow
     * one send.
     */
    const addDuplicateJobs = async (email: { id: string }, copies: number) => {
      const stored = await db.email.findUniqueOrThrow({ where: { id: email.id } });
      for (let copy = 0; copy < copies; copy += 1) {
        await queue.add(SEND_EMAIL_JOB, jobFor(stored).data, {
          jobId: `duplicate-${copy}-${email.id}`,
        });
      }
    };

    it('send each email once, with three workers and three jobs per email', async () => {
      const transport = recordingTransport();
      transport.setDelay(20);
      for (let i = 0; i < 3; i += 1) {
        // A job that finds its email mid-send waits for the claim to reach this
        // age and looks again; kept short so the test does not wait a minute.
        await workers.start({ transport, concurrency: 5, claimStaleAfterMs: 300 });
      }
      const campaign = await createCampaign(db);
      const created = [];
      for (let sequence = 0; sequence < 40; sequence += 1) {
        created.push(
          await createEmail(db, {
            campaignId: campaign.id,
            sequence,
            scheduledAt: new Date(Date.now() - 1000),
          }),
        );
      }

      await enqueuer.enqueuePending();
      for (const email of created) await addDuplicateJobs(email, 2);

      await waitFor(async () => (await db.email.count({ where: { status: 'SENT' } })) === 40, {
        timeoutMs: 15_000,
        what: 'all 40 emails to be sent',
      });
      // Let the duplicate jobs run their course too.
      await waitFor(async () => {
        const counts = await queue.getJobCounts('waiting', 'active', 'delayed');
        return Object.values(counts).reduce((sum, n) => sum + n, 0) === 0;
      });

      // 120 jobs ran; 40 messages were sent, one per email.
      const recipients = transport.sends.map((send) => send.message.to);
      expect(recipients).toHaveLength(40);
      expect(new Set(recipients).size).toBe(40);
      const messageIds = transport.sends.map((send) => send.message.messageId);
      expect(new Set(messageIds).size).toBe(40);
      expect(await db.email.count({ where: { status: 'SENT', attemptCount: 1 } })).toBe(40);
      expect(await db.email.count({ where: { status: { not: 'SENT' } } })).toBe(0);
      expect(logs.byEvent('EMAIL_SENT')).toHaveLength(40);
      // Each of the 80 losing jobs says so at least once (twice, if it first
      // found the email mid-send and came back later).
      const skips = logs.byEvent('EMAIL_CLAIM_SKIPPED');
      expect(skips.filter((line) => line.reason !== 'claimed_by_another_attempt')).toHaveLength(80);
    });

    it('do nothing for a job whose email was sent long ago', async () => {
      const transport = recordingTransport();
      await workers.start({ transport });
      const email = await createEmail(db, sentAt(new Date(Date.now() - 86_400_000)));

      await queue.add(SEND_EMAIL_JOB, jobFor(email).data, { jobId: emailJobId(email.id) });
      const job = await waitFor(async () => {
        const found = await queue.getJob(emailJobId(email.id));
        return (await found?.getState()) === 'completed' ? found : null;
      });

      expect(job.returnvalue).toEqual({ outcome: 'skipped', reason: 'status_sent' });
      expect(transport.sends).toEqual([]);
      expect(await row(email.id)).toEqual(email);
    });
  });
});
