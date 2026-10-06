import { describe, expect, it } from 'vitest';
import type { ScheduleResult } from '../../src/modules/campaigns/schedule.service.js';
import { emailJobId, SEND_EMAIL_JOB } from '../../src/queues/names.js';
import { useTestApp } from '../helpers/app.js';
import { loginAs } from '../helpers/auth.js';
import { createSender } from '../helpers/factories.js';
import { dataOf } from '../helpers/http.js';

/**
 * AT-1 — Schedule a future email.
 *
 *   Create an email for a future timestamp.
 *   Expected: a database record exists, and a BullMQ delayed job exists.
 */
describe('AT-1: scheduling a future email', () => {
  const { app, db, queue, redis } = useTestApp();

  it('creates a database row and a BullMQ delayed job for each recipient', async () => {
    const { agent, user } = await loginAs(app);
    const sender = await createSender(db, { userId: user.id });
    const startAt = new Date(Date.now() + 60 * 60 * 1000);

    const response = await agent.post('/api/emails/schedule').send({
      senderId: sender.id,
      subject: 'Meeting follow-up',
      bodyHtml: '<p>Hi, just wanted to follow up on our meeting.</p>',
      recipients: ['ada@example.com', 'grace@example.com', 'alan@example.com'],
      startAt: startAt.toISOString(),
      delaySeconds: 120,
      hourlyLimit: 200,
    });
    const requestFinishedAt = Date.now();

    expect(response.status).toBe(201);
    const { campaignId } = dataOf<ScheduleResult>(response);

    // --- The database record exists -------------------------------------------------
    const emails = await db.email.findMany({ where: { campaignId }, orderBy: { sequence: 'asc' } });
    expect(emails).toHaveLength(3);
    for (const [index, email] of emails.entries()) {
      expect(email).toMatchObject({
        status: 'SCHEDULED',
        sequence: index,
        bullJobId: emailJobId(email.id),
        attemptCount: 0,
      });
      expect(email.scheduledAt.getTime()).toBe(startAt.getTime() + index * 120_000);
      expect(email.enqueuedAt).toBeInstanceOf(Date);
    }

    // --- The BullMQ delayed job exists ------------------------------------------------
    for (const email of emails) {
      const job = await queue.getJob(emailJobId(email.id));

      expect(job, `no job for ${email.recipient}`).toBeDefined();
      expect(job?.id).toBe(`email-${email.id}`);
      expect(job?.name).toBe(SEND_EMAIL_JOB);
      expect(await job?.getState()).toBe('delayed');
      expect(job?.data).toEqual({
        emailId: email.id,
        campaignId,
        senderId: sender.id,
        userId: user.id,
        scheduledAt: email.scheduledAt.toISOString(),
      });

      // Due at the planned time: the job was added just before the request
      // finished, with a delay measured from that moment.
      const dueAt = (job?.timestamp ?? 0) + (job?.opts.delay ?? 0);
      expect(Math.abs(dueAt - email.scheduledAt.getTime())).toBeLessThan(50);
      expect(job?.timestamp).toBeLessThanOrEqual(requestFinishedAt);
    }

    // --- And it is the queue, not this process, that holds the schedule --------------
    expect(await queue.getJobCounts('delayed', 'waiting', 'active')).toEqual({
      delayed: 3,
      waiting: 0,
      active: 0,
    });
    expect(await redis.zcard('bull:email-send:delayed')).toBe(3);
  });

  it('orders the delayed jobs by their planned times', async () => {
    const { agent, user } = await loginAs(app);
    const sender = await createSender(db, { userId: user.id });

    await agent.post('/api/emails/schedule').send({
      senderId: sender.id,
      subject: 'Hello',
      bodyHtml: '<p>Hi</p>',
      recipients: ['first@example.com', 'second@example.com', 'third@example.com'],
      startAt: new Date(Date.now() + 3_600_000).toISOString(),
      delaySeconds: 2,
      hourlyLimit: 200,
    });

    const delayed = (await queue.getDelayed(0, -1)).sort(
      (a, b) => a.timestamp + (a.opts.delay ?? 0) - (b.timestamp + (b.opts.delay ?? 0)),
    );
    const recipients = await Promise.all(
      delayed.map(
        async (job) =>
          (await db.email.findUniqueOrThrow({ where: { id: job.data.emailId } })).recipient,
      ),
    );

    expect(recipients).toEqual(['first@example.com', 'second@example.com', 'third@example.com']);
  });
});
