import { describe, expect, it } from 'vitest';
import type { Email } from '../../src/generated/prisma/client.js';
import type { ScheduleResult } from '../../src/modules/campaigns/schedule.service.js';
import { createEmailRepository } from '../../src/modules/emails/email.repository.js';
import { createEmailEnqueuer } from '../../src/queues/enqueue.js';
import { emailJobId, SEND_EMAIL_JOB } from '../../src/queues/names.js';
import { useTestApp } from '../helpers/app.js';
import { loginAs } from '../helpers/auth.js';
import { testConfig } from '../helpers/config.js';
import { dataOf } from '../helpers/http.js';
import { waitFor } from '../helpers/queue.js';
import { createLocalSmtpSender, localSmtpTransport } from '../helpers/smtp-sender.js';
import { useSmtpServer } from '../helpers/smtp-server.js';
import { useTestWorkers } from '../helpers/worker.js';

/**
 * A second job for an email that is already finished does nothing, even when
 * the queue has forgotten the first one.
 *
 * A deterministic job ID stops a duplicate job only while the original is
 * still in Redis. BullMQ removes finished jobs after a while (a day for
 * completed ones, a week for failed ones, see `emailJobDefaults`), and Redis
 * can lose everything. After that, nothing in the queue remembers that the
 * email was ever handled, and a job for it can be added again.
 *
 * What stops the second send then is not in Redis at all: the worker claims
 * an email with one UPDATE that only matches a row still in SCHEDULED, and
 * PostgreSQL remembers that this one is not.
 */
describe('a job re-added after the queue forgot the original', () => {
  const { app, db, queue, redis, config, logs } = useTestApp({
    configure: () => testConfig({ MIN_SEND_DELAY_MS: '0' }),
    queue: { attempts: 2, backoffMs: 40 },
  });
  const workers = useTestWorkers({ db, logger: logs.logger });
  const server = useSmtpServer();
  const enqueuer = createEmailEnqueuer({ queue, emails: createEmailRepository(db) });

  const startWorker = () =>
    workers.start({
      transport: localSmtpTransport(config),
      concurrency: 5,
      // A job that finds its email mid-send waits until the claim is this old
      // and looks again (over a minute in production).
      claimStaleAfterMs: 300,
    });

  /** Schedules through the API, lets a running worker handle it, and returns the finished rows. */
  const scheduleAndFinish = async (recipients: string[]): Promise<Email[]> => {
    const { agent, user } = await loginAs(app);
    const sender = await createLocalSmtpSender(db, config, server(), { userId: user.id });
    const response = await agent.post('/api/emails/schedule').send({
      senderId: sender.id,
      subject: 'Meeting follow-up',
      bodyHtml: '<p>Hi, just following up.</p>',
      recipients,
      delaySeconds: 0,
      hourlyLimit: 200,
    });
    const { campaignId } = dataOf<ScheduleResult>(response);
    return waitFor(
      async () => {
        const rows = await db.email.findMany({
          where: { campaignId },
          orderBy: { sequence: 'asc' },
        });
        return rows.every((row) => row.status === 'SENT' || row.status === 'FAILED') ? rows : null;
      },
      { what: 'every email to reach a final status' },
    );
  };

  const dataFor = (email: Email) => ({
    emailId: email.id,
    campaignId: email.campaignId,
    senderId: email.senderId,
    userId: email.userId,
    scheduledAt: email.scheduledAt.toISOString(),
  });

  const jobFinished = (id: string, state: 'completed' | 'failed' = 'completed') =>
    waitFor(async () => (await queue.getJobState(emailJobId(id))) === state, {
      what: `the job to be ${state}`,
    });

  const queueIsIdle = () =>
    waitFor(async () => {
      const counts = await queue.getJobCounts('waiting', 'active', 'delayed', 'prioritized');
      return Object.values(counts).reduce((sum, n) => sum + n, 0) === 0;
    });

  it('sends nothing when the job of a sent email is removed, added again, and run', async () => {
    await startWorker();
    const [sent] = await scheduleAndFinish(['ada@example.com']);
    if (!sent) throw new Error('no email was scheduled');
    await jobFinished(sent.id);
    expect(sent.status).toBe('SENT');
    expect(server().sessions).toHaveLength(1);

    // While the finished job is still in Redis, the queue itself refuses a second one.
    await queue.add(SEND_EMAIL_JOB, dataFor(sent), { jobId: emailJobId(sent.id) });
    expect(await queue.getJobState(emailJobId(sent.id))).toBe('completed');

    // BullMQ's retention removes it. Now the queue knows nothing about this email.
    await queue.clean(0, 1000, 'completed');
    expect(await queue.getJob(emailJobId(sent.id))).toBeUndefined();

    // The same job can be added again, and this time it is accepted and run.
    await queue.add(SEND_EMAIL_JOB, dataFor(sent), { jobId: emailJobId(sent.id) });
    await jobFinished(sent.id);
    const second = await queue.getJob(emailJobId(sent.id));

    // It ran, found the email already sent, and did nothing.
    expect(second?.returnvalue).toEqual({ outcome: 'skipped', reason: 'status_sent' });
    expect(server().sessions).toHaveLength(1);
    expect(server().accepted).toHaveLength(1);
    // The row is exactly as the first send left it.
    expect(await db.email.findUniqueOrThrow({ where: { id: sent.id } })).toEqual(sent);
    expect(logs.byEvent('EMAIL_SENT')).toHaveLength(1);
    expect(logs.byEvent('EMAIL_CLAIM_SKIPPED')).toMatchObject([
      { emailId: sent.id, reason: 'status_sent' },
    ]);
  });

  it('holds however many times the job comes back', async () => {
    await startWorker();
    const [sent] = await scheduleAndFinish(['ada@example.com']);
    if (!sent) throw new Error('no email was scheduled');

    for (let round = 0; round < 5; round += 1) {
      await jobFinished(sent.id);
      await queue.clean(0, 1000, 'completed');
      await queue.add(SEND_EMAIL_JOB, dataFor(sent), { jobId: emailJobId(sent.id) });
    }
    await jobFinished(sent.id);

    expect(server().sessions).toHaveLength(1);
    expect(await db.email.findUniqueOrThrow({ where: { id: sent.id } })).toEqual(sent);
  });

  it('does not retry a failed email either: failed is final', async () => {
    server().at('RCPT', '550 5.1.1 No such user here');
    await startWorker();
    const [failed] = await scheduleAndFinish(['nobody@example.com']);
    if (!failed) throw new Error('no email was scheduled');
    await jobFinished(failed.id, 'failed');
    expect(failed).toMatchObject({ status: 'FAILED', failureCode: 'SMTP_PERMANENT' });
    expect(server().sessions).toHaveLength(1);

    // The server would accept it now. It must not get the chance.
    server().reset();
    await queue.clean(0, 1000, 'failed');
    expect(await queue.getJob(emailJobId(failed.id))).toBeUndefined();
    await queue.add(SEND_EMAIL_JOB, dataFor(failed), { jobId: emailJobId(failed.id) });
    await jobFinished(failed.id);

    expect((await queue.getJob(emailJobId(failed.id)))?.returnvalue).toEqual({
      outcome: 'skipped',
      reason: 'status_failed',
    });
    expect(server().sessions).toHaveLength(0);
    expect(await db.email.findUniqueOrThrow({ where: { id: failed.id } })).toEqual(failed);
  });

  it('sends nothing when Redis loses everything and every job is added again', async () => {
    await startWorker();
    const recipients = Array.from({ length: 12 }, (_, i) => `lead-${i}@example.com`);
    const finished = await scheduleAndFinish(recipients);
    expect(finished.every((row) => row.status === 'SENT')).toBe(true);
    await queueIsIdle();
    expect(server().accepted).toHaveLength(12);

    // Total loss of queue state.
    await redis.flushdb();
    expect(await queue.getJobCounts()).toMatchObject({ completed: 0, delayed: 0, waiting: 0 });

    // Someone re-creates a job for every email, by hand, twice over.
    for (const email of finished) {
      await queue.add(SEND_EMAIL_JOB, dataFor(email), { jobId: emailJobId(email.id) });
      await queue.add(SEND_EMAIL_JOB, dataFor(email), { jobId: `again-${email.id}` });
    }
    await waitFor(async () => (await queue.getJobCounts('completed')).completed === 24, {
      what: 'all 24 re-added jobs to run',
    });

    expect(server().accepted).toHaveLength(12);
    expect(server().sessions).toHaveLength(12);
    expect(await db.email.findMany({ orderBy: { sequence: 'asc' } })).toEqual(finished);
    expect(logs.byEvent('EMAIL_CLAIM_SKIPPED')).toHaveLength(24);
  });

  it("the application's own enqueue routine never offers a finished email to the queue again", async () => {
    await startWorker();
    const finished = await scheduleAndFinish(['ada@example.com', 'grace@example.com']);
    await queueIsIdle();
    await redis.flushdb();
    // As after a crash that lost the "enqueued" marks, or an operator's reconcile run.
    await db.email.updateMany({ data: { enqueuedAt: null } });

    const enqueued = await enqueuer.enqueuePending();

    expect(enqueued).toBe(0);
    expect(await queue.getJobCounts()).toMatchObject({ waiting: 0, delayed: 0, active: 0 });
    expect(server().accepted).toHaveLength(finished.length);
  });

  it('still sends an email that was never sent, after the same loss', async () => {
    // The other half of the guarantee: the guard blocks repeats, not first sends.
    const { agent, user } = await loginAs(app);
    const sender = await createLocalSmtpSender(db, config, server(), { userId: user.id });
    const response = await agent.post('/api/emails/schedule').send({
      senderId: sender.id,
      subject: 'Hello',
      bodyHtml: '<p>Hello</p>',
      recipients: ['ada@example.com'],
      startAt: new Date(Date.now() + 60_000).toISOString(),
      delaySeconds: 0,
      hourlyLimit: 200,
    });
    const { campaignId } = dataOf<ScheduleResult>(response);
    const email = await db.email.findFirstOrThrow({ where: { campaignId } });
    await redis.flushdb();
    await startWorker();

    await queue.add(SEND_EMAIL_JOB, dataFor(email), { jobId: emailJobId(email.id) });
    await queue.add(SEND_EMAIL_JOB, dataFor(email), { jobId: `again-${email.id}` });
    await waitFor(async () => (await queue.getJobCounts('completed')).completed === 2);

    expect(server().accepted).toHaveLength(1);
    expect((await db.email.findUniqueOrThrow({ where: { id: email.id } })).status).toBe('SENT');
  });
});
