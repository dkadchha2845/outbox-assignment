import { Worker } from 'bullmq';
import { beforeEach, describe, expect, it } from 'vitest';
import { newId } from '../../../src/lib/ids.js';
import { createEmailRepository } from '../../../src/modules/emails/email.repository.js';
import { createEmailEnqueuer } from '../../../src/queues/enqueue.js';
import { EMAIL_QUEUE, emailJobId, SEND_EMAIL_JOB } from '../../../src/queues/names.js';
import { deferJob } from '../../../src/workers/defer.js';
import { useTestDatabase } from '../../helpers/db.js';
import { createEmail, createSender, createCampaign } from '../../helpers/factories.js';
import { captureLogs } from '../../helpers/logs.js';
import { useTestQueue, waitFor } from '../../helpers/queue.js';
import { useTestRedis } from '../../helpers/redis.js';
import { ambiguous, permanent, recordingTransport, transient } from '../../helpers/transport.js';
import { useTestWorkers } from '../../helpers/worker.js';

const ATTEMPTS = 3;

describe('email job lifecycle', () => {
  const db = useTestDatabase();
  useTestRedis();
  // Three attempts, with a 40 ms backoff so retries happen within the test.
  const { queue, connect } = useTestQueue({ attempts: ATTEMPTS, backoffMs: 40 });
  const logs = captureLogs();
  const emails = createEmailRepository(db);
  const enqueuer = createEmailEnqueuer({ queue, emails });
  const workers = useTestWorkers({ db, logger: logs.logger });

  beforeEach(() => {
    logs.clear();
  });

  /** A due email with its queue job. */
  const dueEmail = async (fields: Parameters<typeof createEmail>[1] = {}) => {
    const email = await createEmail(db, { scheduledAt: new Date(Date.now() - 1000), ...fields });
    await enqueuer.enqueuePending();
    return email;
  };
  const row = (id: string) => db.email.findUniqueOrThrow({ where: { id } });
  const jobState = async (id: string) => (await queue.getJob(emailJobId(id)))?.getState();
  const finished = (id: string) =>
    waitFor(
      async () => {
        const current = await row(id);
        return current.status === 'SENT' || current.status === 'FAILED' ? current : null;
      },
      { timeoutMs: 8000, what: 'the email to reach a final status' },
    );

  describe('success', () => {
    it('completes the job after one attempt', async () => {
      const transport = recordingTransport();
      await workers.start({ transport });

      const email = await dueEmail();
      const final = await finished(email.id);

      expect(final).toMatchObject({ status: 'SENT', attemptCount: 1, failureReason: null });
      expect(transport.sends).toHaveLength(1);
      await waitFor(async () => (await jobState(email.id)) === 'completed');
    });
  });

  describe('a temporary failure (the server did not take the message)', () => {
    it('is retried after a backoff, and the retry succeeds', async () => {
      const transport = recordingTransport();
      transport.failNext(transient('421 4.7.0 Try again later'));
      await workers.start({ transport });

      const email = await dueEmail();
      const final = await finished(email.id);

      expect(final).toMatchObject({ status: 'SENT', attemptCount: 2, failureReason: null });
      expect(transport.sends).toHaveLength(2);
      // The same Message-ID on both attempts.
      expect(new Set(transport.sends.map((send) => send.message.messageId)).size).toBe(1);
      // Not immediately: BullMQ waited out the backoff.
      expect((transport.sends[1]?.at ?? 0) - (transport.sends[0]?.at ?? 0)).toBeGreaterThanOrEqual(
        35,
      );
      expect(logs.byEvent('EMAIL_RETRY_SCHEDULED')).toMatchObject([
        {
          emailId: email.id,
          attempt: 1,
          attemptsAllowed: ATTEMPTS,
          reason: '421 4.7.0 Try again later',
        },
      ]);
    });

    it('puts the email back to SCHEDULED between attempts, keeping the reason', async () => {
      const transport = recordingTransport();
      transport.failNext(transient('451 4.3.0 Temporary failure'));
      transport.setDelay(0);
      await workers.start({ transport });
      const email = await dueEmail();

      const between = await waitFor(async () => {
        const current = await row(email.id);
        return current.attemptCount === 1 && current.status === 'SCHEDULED' ? current : null;
      });

      expect(between).toMatchObject({
        status: 'SCHEDULED',
        claimToken: null,
        failureReason: '451 4.3.0 Temporary failure',
        finalizedAt: null,
      });
      await finished(email.id);
    });

    it('fails the email once every allowed attempt has been used', async () => {
      const transport = recordingTransport();
      transport.failNext(transient('421 4.7.0 Try again later'), ATTEMPTS);
      await workers.start({ transport });

      const email = await dueEmail();
      const final = await finished(email.id);

      expect(final).toMatchObject({
        status: 'FAILED',
        failureCode: 'ATTEMPTS_EXHAUSTED',
        failureReason: `421 4.7.0 Try again later (after ${ATTEMPTS} attempts)`,
        attemptCount: ATTEMPTS,
      });
      expect(final.failedAt).toBeInstanceOf(Date);
      expect(transport.sends).toHaveLength(ATTEMPTS);
      await waitFor(async () => (await jobState(email.id)) === 'failed');
      // And it stays failed: nothing sends it a fourth time.
      await new Promise((resolve) => setTimeout(resolve, 400));
      expect(transport.sends).toHaveLength(ATTEMPTS);
    });

    it('backs off longer before each retry', async () => {
      const transport = recordingTransport();
      transport.failNext(transient(), ATTEMPTS);
      await workers.start({ transport });
      // A base long enough to measure: BullMQ promotes delayed jobs with a
      // granularity of some tens of milliseconds.
      const email = await createEmail(db, { scheduledAt: new Date(Date.now() - 1000) });
      await queue.add(
        SEND_EMAIL_JOB,
        {
          emailId: email.id,
          campaignId: email.campaignId,
          senderId: email.senderId,
          userId: email.userId,
          scheduledAt: email.scheduledAt.toISOString(),
        },
        { jobId: emailJobId(email.id), backoff: { type: 'exponential', delay: 300 } },
      );

      await finished(email.id);

      const [first, second, third] = transport.sends.map((send) => send.at);
      const gapOne = (second ?? 0) - (first ?? 0);
      const gapTwo = (third ?? 0) - (second ?? 0);
      // Exponential from 300 ms: about 300, then about 600.
      expect(gapOne).toBeGreaterThanOrEqual(290);
      expect(gapOne).toBeLessThan(550);
      expect(gapTwo).toBeGreaterThanOrEqual(590);
      expect(gapTwo).toBeLessThan(900);
    });
  });

  describe('a refusal (the server said no)', () => {
    it('fails the email after one attempt and is never retried', async () => {
      const transport = recordingTransport();
      transport.failNext(permanent('550 5.1.1 Mailbox does not exist'));
      await workers.start({ transport });

      const email = await dueEmail();
      const final = await finished(email.id);

      expect(final).toMatchObject({
        status: 'FAILED',
        failureCode: 'SMTP_PERMANENT',
        failureReason: '550 5.1.1 Mailbox does not exist',
        attemptCount: 1,
        sentAt: null,
      });
      await waitFor(async () => (await jobState(email.id)) === 'failed');
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(transport.sends).toHaveLength(1);
      expect(logs.byEvent('EMAIL_FAILED')).toMatchObject([
        { emailId: email.id, failureCode: 'SMTP_PERMANENT', level: 'error' },
      ]);
      expect((await queue.getJob(emailJobId(email.id)))?.failedReason).toBe(
        '550 5.1.1 Mailbox does not exist',
      );
    });
  });

  describe('an uncertain outcome (the message may have been accepted)', () => {
    it('fails the email as ambiguous and never sends it again, though attempts remain', async () => {
      const transport = recordingTransport();
      transport.failNext(ambiguous('Connection closed after the message was transmitted'));
      await workers.start({ transport });

      const email = await dueEmail();
      const final = await finished(email.id);

      expect(final).toMatchObject({
        status: 'FAILED',
        failureCode: 'AMBIGUOUS_SMTP_OUTCOME',
        attemptCount: 1,
      });
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(transport.sends).toHaveLength(1);
      expect(logs.byEvent('EMAIL_AMBIGUOUS')).toHaveLength(1);
      await waitFor(async () => (await jobState(email.id)) === 'failed');
    });

    it('treats an error the transport could not classify the same way: assume it may have gone out', async () => {
      const transport = recordingTransport();
      transport.failNext(new TypeError("Cannot read properties of undefined (reading 'write')"));
      await workers.start({ transport });

      const email = await dueEmail();
      const final = await finished(email.id);

      expect(final).toMatchObject({ status: 'FAILED', failureCode: 'AMBIGUOUS_SMTP_OUTCOME' });
      // The internal error text is not what gets stored and shown.
      expect(final.failureReason).toBe('The mail transport failed unexpectedly.');
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(transport.sends).toHaveLength(1);
    });
  });

  describe('a sender deactivated after scheduling', () => {
    it('fails the email without contacting the mail server', async () => {
      const transport = recordingTransport();
      await workers.start({ transport });
      const sender = await createSender(db, { isActive: false });
      const campaign = await createCampaign(db, { senderId: sender.id });

      const email = await dueEmail({ campaignId: campaign.id });
      const final = await finished(email.id);

      expect(final).toMatchObject({ status: 'FAILED', failureCode: 'SENDER_INACTIVE' });
      expect(transport.sends).toEqual([]);
    });
  });

  describe('when the send succeeded but recording it fails', () => {
    it('retries the database write, not the send', async () => {
      const transport = recordingTransport();
      let failures = 2;
      const flaky = {
        ...emails,
        markSent: (...args: Parameters<typeof emails.markSent>) => {
          if (failures > 0) {
            failures -= 1;
            return Promise.reject(new Error('connection terminated unexpectedly'));
          }
          return emails.markSent(...args);
        },
      };
      await workers.start({ transport, emails: flaky });

      const email = await dueEmail();
      const final = await finished(email.id);

      expect(final).toMatchObject({ status: 'SENT', attemptCount: 1 });
      expect(transport.sends).toHaveLength(1);
    });

    it('never resends if the write keeps failing, and gives the email a final status once it can', async () => {
      const transport = recordingTransport();
      const broken = {
        ...emails,
        markSent: () => Promise.reject(new Error('connection terminated unexpectedly')),
      };
      // A claim counts as abandoned after 400 ms here, instead of over a minute.
      await workers.start({ transport, emails: broken, claimStaleAfterMs: 400 });

      const email = await dueEmail();
      const final = await finished(email.id);

      // Sent once. The job came back after the claim expired, found the email
      // still claimed, and closed it without sending.
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(transport.sends).toHaveLength(1);
      expect(final).toMatchObject({
        status: 'FAILED',
        attemptCount: 1,
        failureCode: 'AMBIGUOUS_SMTP_OUTCOME',
        messageId: null,
      });
      // What was known at the time of the send is in the log, Message-ID included.
      expect(logs.byEvent('EMAIL_AMBIGUOUS')).toMatchObject([
        {
          emailId: email.id,
          reason: 'sent_but_not_recorded',
          messageId: `<${email.id}@ethereal.email>`,
        },
        { emailId: email.id, reason: 'abandoned_claim' },
      ]);
      await waitFor(async () => (await jobState(email.id)) === 'failed');
    });
  });

  describe('putting a running job back to wait', () => {
    /**
     * Runs a job that defers itself `deferrals` times before finishing, and
     * reports what BullMQ's attempt counter showed at the start of each run.
     */
    const runDeferring = async (deferrals: number, deferMs: number) => {
      const runs: { at: number; attemptsMade: number }[] = [];
      const worker = new Worker(
        EMAIL_QUEUE,
        async (job, token) => {
          runs.push({ at: Date.now(), attemptsMade: job.attemptsMade });
          if (runs.length <= deferrals) await deferJob(job, token, Date.now() + deferMs);
          return { outcome: 'sent' as const };
        },
        { connection: connect('worker') },
      );
      const id = newId();
      try {
        await queue.add(
          SEND_EMAIL_JOB,
          {
            emailId: id,
            campaignId: id,
            senderId: id,
            userId: id,
            scheduledAt: new Date().toISOString(),
          },
          { jobId: emailJobId(id), attempts: 1 },
        );
        await waitFor(async () => (await jobState(id)) === 'completed', { timeoutMs: 8000 });
        return { runs, job: await queue.getJob(emailJobId(id)) };
      } finally {
        await worker.close();
      }
    };

    it('does not use up an attempt, even for a job that is allowed only one', async () => {
      const { runs, job } = await runDeferring(3, 150);

      // Ran four times in all: three deferrals, then the run that finished.
      expect(runs).toHaveLength(4);
      // With `attempts: 1`, a deferral that counted as an attempt would have
      // failed the job. BullMQ's counter stayed at zero throughout.
      expect(runs.map((run) => run.attemptsMade)).toEqual([0, 0, 0, 0]);
      expect(job?.failedReason).toBeUndefined();
      expect(await job?.getState()).toBe('completed');
    });

    it('waits in Redis for the requested time, not in the worker', async () => {
      const { runs } = await runDeferring(1, 400);

      const waited = (runs[1]?.at ?? 0) - (runs[0]?.at ?? 0);
      expect(waited).toBeGreaterThanOrEqual(390);
      expect(waited).toBeLessThan(1500);
    });

    it('refuses to defer a job without the lock token of the worker holding it', async () => {
      const email = await dueEmail();
      const job = await queue.getJob(emailJobId(email.id));
      if (!job) throw new Error('job missing');

      await expect(deferJob(job, undefined, Date.now() + 1000)).rejects.toThrow(
        /worker that is processing/,
      );
    });
  });

  describe('stopping a worker', () => {
    it('lets a send that is in progress finish, and leaves nothing half-done', async () => {
      const transport = recordingTransport();
      transport.setDelay(600);
      const worker = await workers.start({ transport });
      const email = await dueEmail();
      await waitFor(async () => (await row(email.id)).status === 'PROCESSING');

      // Ask the worker to stop while the send is under way.
      await worker.close();

      expect(await row(email.id)).toMatchObject({ status: 'SENT', attemptCount: 1 });
      expect(await db.email.count({ where: { status: 'PROCESSING' } })).toBe(0);
      expect(transport.sends).toHaveLength(1);
    });
  });
});
