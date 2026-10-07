import { Worker } from 'bullmq';
import { beforeEach, describe, expect, it } from 'vitest';
import { newId } from '../../../src/lib/ids.js';
import { createEmailRepository } from '../../../src/modules/emails/email.repository.js';
import type {
  SendEmailJob,
  SendEmailJobData,
  SendEmailJobResult,
} from '../../../src/queues/email-queue.js';
import { createEmailEnqueuer } from '../../../src/queues/enqueue.js';
import { EMAIL_QUEUE, emailJobId, SEND_EMAIL_JOB } from '../../../src/queues/names.js';
import { MAX_JOB_STALLS } from '../../../src/workers/email-send.processor.js';
import { createEmailSendWorker } from '../../../src/workers/email-send.worker.js';
import { useTestDatabase } from '../../helpers/db.js';
import { createEmail } from '../../helpers/factories.js';
import { captureLogs } from '../../helpers/logs.js';
import { useTestQueue, waitFor } from '../../helpers/queue.js';
import { useTestRedis } from '../../helpers/redis.js';
import { recordingTransport } from '../../helpers/transport.js';
import { useTestWorkers } from '../../helpers/worker.js';

/**
 * What the next worker does with a job whose first worker is gone.
 *
 * A worker "dies" here by taking a job from the queue for real, through
 * BullMQ, and then never touching it again: its hold on the job runs out and
 * BullMQ hands the job on. That is what a crash looks like from Redis. Real
 * processes killed with SIGKILL are in test/acceptance/worker-crash.test.ts;
 * this file covers every branch of the decision, with short time limits.
 */

/** How quickly a dead worker's job is handed on, in these tests. */
const LOCK_MS = 400;
/** How old a claim must be before it counts as abandoned, in these tests. */
const STALE_MS = 900;

describe('recovering a job whose worker is gone', () => {
  const db = useTestDatabase();
  useTestRedis();
  const { queue, connect } = useTestQueue({ attempts: 3, backoffMs: 40 });
  const logs = captureLogs();
  const emails = createEmailRepository(db);
  const enqueuer = createEmailEnqueuer({ queue, emails });
  const workers = useTestWorkers({ db, logger: logs.logger });

  beforeEach(() => {
    logs.clear();
  });

  const dueEmail = async () => {
    const email = await createEmail(db, { scheduledAt: new Date(Date.now() - 1000) });
    await enqueuer.enqueuePending();
    return email;
  };
  const row = (id: string) => db.email.findUniqueOrThrow({ where: { id } });
  const jobState = (id: string) => queue.getJobState(emailJobId(id));
  const startWorker = (transport = recordingTransport()) =>
    workers
      .start({ transport, lockDurationMs: LOCK_MS, claimStaleAfterMs: STALE_MS })
      .then(() => transport);
  const finished = (id: string) =>
    waitFor(
      async () => {
        const current = await row(id);
        return current.status === 'SENT' || current.status === 'FAILED' ? current : null;
      },
      { timeoutMs: 10_000, what: 'the email to reach a final status' },
    );

  /**
   * A worker that takes the next job and is never heard from again. Returns
   * once the job is in its hands. `afterTaking` runs while it holds the job,
   * for whatever the dying worker got done first.
   */
  const takeJobAndVanish = async (
    afterTaking: (job: SendEmailJob) => Promise<void> = async () => {},
  ) => {
    const doomed = new Worker<SendEmailJobData, SendEmailJobResult>(EMAIL_QUEUE, null, {
      connection: connect('worker'),
      lockDuration: LOCK_MS,
      // It will not be around to renew anything.
      skipLockRenewal: true,
      skipStalledCheck: true,
    });
    const job = (await waitFor(() => doomed.getNextJob(newId()), {
      what: 'a job to take',
    })) as SendEmailJob;
    await afterTaking(job);
    // Dropped without completing, failing, or releasing the job.
    await doomed.close(true);
    return job;
  };

  describe('the worker died before claiming the email', () => {
    it('the email is sent once by the next worker', async () => {
      const email = await dueEmail();
      await takeJobAndVanish();
      expect(await row(email.id)).toMatchObject({ status: 'SCHEDULED', attemptCount: 0 });
      expect(await jobState(email.id)).toBe('active');

      const transport = await startWorker();
      const final = await finished(email.id);

      expect(final).toMatchObject({ status: 'SENT', attemptCount: 1 });
      expect(transport.sends).toHaveLength(1);
      const job = await queue.getJob(emailJobId(email.id));
      expect(job?.stalledCounter).toBe(1);
    });

    /**
     * A worker, built exactly as the worker process builds one, that takes the
     * job, gets nowhere with it, and is then gone. Being a real worker, it is
     * also what notices that the previous one died and takes the job over, so
     * a chain of these is a chain of crashes with nothing else involved.
     */
    const loseAWorker = async () => {
      let signalTaken: () => void = () => {};
      const taken = new Promise<void>((resolve) => (signalTaken = resolve));
      const worker = createEmailSendWorker({
        connection: connect('worker'),
        concurrency: 1,
        lockDurationMs: LOCK_MS,
        logger: logs.logger,
        processor: () => {
          signalTaken();
          // Never finishes: the process "died" with the job in hand.
          return new Promise(() => {});
        },
      });
      await taken;
      await worker.close(true);
    };

    it('is still sent once after losing its worker several times in a row', async () => {
      const email = await dueEmail();
      for (let death = 0; death < MAX_JOB_STALLS; death += 1) await loseAWorker();
      expect((await row(email.id)).status).toBe('SCHEDULED');

      const transport = await startWorker();
      const final = await finished(email.id);

      expect(final).toMatchObject({ status: 'SENT', attemptCount: 1 });
      expect(transport.sends).toHaveLength(1);
      expect((await queue.getJob(emailJobId(email.id)))?.stalledCounter).toBe(MAX_JOB_STALLS);
    });

    it('is given up on, on the record, once it has lost its worker too many times', async () => {
      const email = await dueEmail();
      for (let death = 0; death < MAX_JOB_STALLS + 1; death += 1) await loseAWorker();

      const transport = await startWorker();
      const final = await finished(email.id);

      // The row says what happened. It is not left SCHEDULED with a dead job.
      expect(final).toMatchObject({
        status: 'FAILED',
        failureCode: 'JOB_ABANDONED',
        failureReason: `The worker stopped ${MAX_JOB_STALLS + 1} times while starting to send this email. Nothing was sent.`,
      });
      expect(transport.sends).toEqual([]);
      await waitFor(async () => (await jobState(email.id)) === 'failed');
    });
  });

  describe('the worker died after claiming the email', () => {
    it('the email is failed as ambiguous and is not sent again', async () => {
      const email = await dueEmail();
      const claimToken = newId();
      await takeJobAndVanish(async (job) => {
        // As far as the dead worker got: it claimed the email.
        await emails.claim(job.data.emailId, claimToken, new Date());
      });
      expect(await row(email.id)).toMatchObject({ status: 'PROCESSING', claimToken });

      const transport = await startWorker();
      const final = await finished(email.id);
      await new Promise((resolve) => setTimeout(resolve, 300));

      expect(final).toMatchObject({
        status: 'FAILED',
        attemptCount: 1,
        claimToken: null,
        failureCode: 'AMBIGUOUS_SMTP_OUTCOME',
        failureReason:
          'The worker sending this email stopped before recording the result. ' +
          'It may or may not have been delivered, so it was not sent again.',
      });
      expect(transport.sends).toEqual([]);
      expect(logs.byEvent('EMAIL_AMBIGUOUS')).toMatchObject([
        { emailId: email.id, reason: 'abandoned_claim' },
      ]);
      await waitFor(async () => (await jobState(email.id)) === 'failed');
    });

    it('waits until the claim is too old for its owner to be alive, and does not fail it sooner', async () => {
      const email = await dueEmail();
      const claimedAt = new Date();
      await takeJobAndVanish(async () => {
        await emails.claim(email.id, newId(), claimedAt);
      });

      await startWorker();
      // The job is handed on after about LOCK_MS, well before the claim is stale.
      const waiting = await waitFor(
        () =>
          logs
            .byEvent('EMAIL_CLAIM_SKIPPED')
            .find((l) => l.reason === 'claimed_by_another_attempt'),
        { what: 'the job to be put back to wait' },
      );
      expect((await row(email.id)).status).toBe('PROCESSING');
      expect(await jobState(email.id)).toBe('delayed');
      expect(waiting.recheckAt).toBe(new Date(claimedAt.getTime() + STALE_MS).toISOString());

      const final = await finished(email.id);

      expect(final.failureCode).toBe('AMBIGUOUS_SMTP_OUTCOME');
      expect(final.failedAt?.getTime()).toBeGreaterThanOrEqual(claimedAt.getTime() + STALE_MS);
    });
  });

  describe('the worker was not dead after all', () => {
    it('lets a slow attempt finish: its result stands, and nothing is failed or resent', async () => {
      // A second job for the same email arrives while the first attempt is
      // still sending. From the outside this is indistinguishable from "the
      // first worker died", until the claim is old enough to be sure.
      const email = await dueEmail();
      const transport = recordingTransport();
      transport.setDelay(500);
      await startWorker(transport);
      await waitFor(async () => (await row(email.id)).status === 'PROCESSING');

      const firstJob = await queue.getJob(emailJobId(email.id));
      if (!firstJob) throw new Error('the first job is missing');
      await queue.add(SEND_EMAIL_JOB, firstJob.data, { jobId: `second-${email.id}` });
      const final = await finished(email.id);
      await waitFor(async () => (await queue.getJobState(`second-${email.id}`)) === 'completed', {
        timeoutMs: 8000,
      });

      expect(final).toMatchObject({ status: 'SENT', attemptCount: 1, failureCode: null });
      expect(transport.sends).toHaveLength(1);
      // The second job waited, then found the email sent.
      const skipped = logs.byEvent('EMAIL_CLAIM_SKIPPED').map((line) => line.reason);
      expect(skipped).toEqual(['claimed_by_another_attempt', 'status_sent']);
      expect(logs.byEvent('EMAIL_AMBIGUOUS')).toEqual([]);
    });

    it('does not overwrite an outcome recorded between its look and its write', async () => {
      const email = await dueEmail();
      const claimToken = newId();
      await emails.claim(email.id, claimToken, new Date(Date.now() - 60_000));
      const transport = recordingTransport();
      // The owner records its result at the very moment recovery reads the row.
      const racing = {
        ...emails,
        findForSending: async (id: string) => {
          const found = await emails.findForSending(id);
          await emails.markSent(id, claimToken, { sentAt: new Date(), messageId: '<owner@x>' });
          return found;
        },
      };
      await workers.start({
        transport,
        emails: racing,
        lockDurationMs: LOCK_MS,
        claimStaleAfterMs: STALE_MS,
      });

      await waitFor(async () => (await jobState(email.id)) === 'completed');

      expect(await row(email.id)).toMatchObject({ status: 'SENT', messageId: '<owner@x>' });
      expect((await queue.getJob(emailJobId(email.id)))?.returnvalue).toEqual({
        outcome: 'skipped',
        reason: 'claim_resolved_meanwhile',
      });
      expect(transport.sends).toEqual([]);
    });
  });

  it('leaves nothing in PROCESSING once every job has run its course', async () => {
    // Twelve emails, each taken by a worker that then vanished. Every other
    // one of those workers got as far as claiming its email first.
    for (let i = 0; i < 12; i += 1) {
      await dueEmail();
      await takeJobAndVanish(async (job) => {
        if (i % 2 === 1) await emails.claim(job.data.emailId, newId(), new Date());
      });
    }
    expect(await db.email.count({ where: { status: 'PROCESSING' } })).toBe(6);

    const transport = await startWorker();
    await waitFor(
      async () => (await db.email.count({ where: { status: { in: ['SENT', 'FAILED'] } } })) === 12,
      { timeoutMs: 15_000, what: 'all twelve emails to be settled' },
    );

    expect(await db.email.count({ where: { status: 'PROCESSING' } })).toBe(0);
    expect(await db.email.count({ where: { status: 'SCHEDULED' } })).toBe(0);
    // The six that were claimed: failed, never sent.
    const failed = await db.email.findMany({ where: { status: 'FAILED' } });
    expect(failed).toHaveLength(6);
    expect(new Set(failed.map((email) => email.failureCode))).toEqual(
      new Set(['AMBIGUOUS_SMTP_OUTCOME']),
    );
    // The six that were not: sent, once each.
    expect(transport.sends).toHaveLength(6);
    expect(new Set(transport.sends.map((send) => send.message.to)).size).toBe(6);
    const failedRecipients = new Set(failed.map((email) => email.recipient));
    expect(transport.sends.some((send) => failedRecipients.has(send.message.to))).toBe(false);
  });
});
