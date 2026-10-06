import { describe, expect, it } from 'vitest';
import { newId } from '../../../src/lib/ids.js';
import { createEmailRepository } from '../../../src/modules/emails/email.repository.js';
import { createEmailEnqueuer } from '../../../src/queues/enqueue.js';
import { emailJobId, SEND_EMAIL_JOB } from '../../../src/queues/names.js';
import { useTestApp } from '../../helpers/app.js';
import { loginAs } from '../../helpers/auth.js';
import { createEmail, createSender } from '../../helpers/factories.js';

describe('deterministic job IDs', () => {
  const { app, db, queue } = useTestApp();
  const enqueuer = createEmailEnqueuer({ queue, emails: createEmailRepository(db) });

  const dataFor = (emailId: string, marker = 'original') => ({
    emailId,
    campaignId: marker,
    senderId: newId(),
    userId: newId(),
    scheduledAt: new Date().toISOString(),
  });
  const countAll = async () =>
    Object.values(
      await queue.getJobCounts('delayed', 'waiting', 'active', 'completed', 'failed'),
    ).reduce((sum, n) => sum + n, 0);

  describe('emailJobId', () => {
    it('is "email-" followed by the email ID, and nothing else', () => {
      expect(emailJobId('0192a1b2-c3d4-7e5f-8a6b-0c1d2e3f4a5b')).toBe(
        'email-0192a1b2-c3d4-7e5f-8a6b-0c1d2e3f4a5b',
      );
    });

    it('gives the same ID for the same email every time, and different IDs for different emails', () => {
      const a = newId();
      const b = newId();

      expect(emailJobId(a)).toBe(emailJobId(a));
      expect(emailJobId(a)).not.toBe(emailJobId(b));
    });
  });

  it('matches the job ID stored on every scheduled email', async () => {
    const { agent, user } = await loginAs(app);
    const sender = await createSender(db, { userId: user.id });
    await agent.post('/api/emails/schedule').send({
      senderId: sender.id,
      subject: 'Hello',
      bodyHtml: '<p>Hi</p>',
      recipients: ['ada@example.com', 'grace@example.com', 'alan@example.com'],
      startAt: new Date(Date.now() + 3_600_000).toISOString(),
      delaySeconds: 2,
      hourlyLimit: 200,
    });

    const stored = await db.email.findMany();
    const jobs = await queue.getDelayed(0, -1);

    expect(jobs.map((job) => job.id).sort()).toEqual(stored.map((email) => email.bullJobId).sort());
    for (const email of stored) expect(email.bullJobId).toBe(emailJobId(email.id));
  });

  describe('adding a job whose ID already exists', () => {
    it('leaves one job', async () => {
      const emailId = newId();
      const opts = { jobId: emailJobId(emailId), delay: 60_000 };

      await queue.add(SEND_EMAIL_JOB, dataFor(emailId), opts);
      await queue.add(SEND_EMAIL_JOB, dataFor(emailId), opts);
      await queue.add(SEND_EMAIL_JOB, dataFor(emailId), opts);

      expect(await countAll()).toBe(1);
    });

    it('keeps the first job exactly as it was: same data, same due time', async () => {
      const emailId = newId();
      await queue.add(SEND_EMAIL_JOB, dataFor(emailId, 'original'), {
        jobId: emailJobId(emailId),
        delay: 60_000,
      });
      const before = await queue.getJob(emailJobId(emailId));

      // A second add tries to change the payload and bring the job forward.
      await queue.add(SEND_EMAIL_JOB, dataFor(emailId, 'replacement'), {
        jobId: emailJobId(emailId),
        delay: 0,
      });

      const after = await queue.getJob(emailJobId(emailId));
      expect(after?.data.campaignId).toBe('original');
      expect(after?.opts.delay).toBe(60_000);
      expect(after?.timestamp).toBe(before?.timestamp);
      expect(await after?.getState()).toBe('delayed');
    });

    it('leaves one job when the same ID is added ten times at once', async () => {
      const emailId = newId();

      await Promise.all(
        Array.from({ length: 10 }, () =>
          queue.add(SEND_EMAIL_JOB, dataFor(emailId), {
            jobId: emailJobId(emailId),
            delay: 60_000,
          }),
        ),
      );

      expect(await countAll()).toBe(1);
    });

    it('leaves one job per email when a batch repeats an ID', async () => {
      const [a, b] = [newId(), newId()];
      const job = (emailId: string) => ({
        name: SEND_EMAIL_JOB as typeof SEND_EMAIL_JOB,
        data: dataFor(emailId),
        opts: { jobId: emailJobId(emailId), delay: 60_000 },
      });

      await queue.addBulk([job(a), job(b), job(a), job(a), job(b)]);

      expect(await countAll()).toBe(2);
    });
  });

  it('gives each email one job however many times it is enqueued', async () => {
    for (let i = 0; i < 4; i += 1) await createEmail(db);

    await enqueuer.enqueuePending();
    await db.email.updateMany({ data: { enqueuedAt: null } });
    await enqueuer.enqueuePending();
    await db.email.updateMany({ data: { enqueuedAt: null } });
    await Promise.all([enqueuer.enqueuePending(), enqueuer.enqueuePending()]);

    expect(await countAll()).toBe(4);
  });

  it('is only a guard while the job exists: once removed, the ID can be added again', async () => {
    // This is why the queue is not the last line of defence. BullMQ removes
    // finished jobs after a while, and then nothing in Redis remembers the ID.
    // What stops a second send in that case is the claim in the database,
    // which the worker tests cover.
    const emailId = newId();
    const opts = { jobId: emailJobId(emailId), delay: 60_000 };
    const first = await queue.add(SEND_EMAIL_JOB, dataFor(emailId), opts);
    await first.remove();

    await queue.add(SEND_EMAIL_JOB, dataFor(emailId), opts);

    expect(await countAll()).toBe(1);
    expect(await queue.getJob(emailJobId(emailId))).toBeDefined();
  });
});
