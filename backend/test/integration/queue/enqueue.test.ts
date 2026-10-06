import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { ScheduleResult } from '../../../src/modules/campaigns/schedule.service.js';
import { createEmailRepository } from '../../../src/modules/emails/email.repository.js';
import { createEmailQueue, type EmailQueue } from '../../../src/queues/email-queue.js';
import { createEmailEnqueuer, type EmailEnqueuer } from '../../../src/queues/enqueue.js';
import { emailJobId } from '../../../src/queues/names.js';
import { createQueueConnection } from '../../../src/redis/client.js';
import { useTestApp } from '../../helpers/app.js';
import { loginAs } from '../../helpers/auth.js';
import {
  buildEmail,
  createCampaign,
  createEmail,
  createSender,
  failedAt,
  sentAt,
} from '../../helpers/factories.js';
import { dataOf, errorOf } from '../../helpers/http.js';

const ENDPOINT = '/api/emails/schedule';

describe('enqueueing', () => {
  const { app, db, queue, logs } = useTestApp({
    configure: (config) => ({
      ...config,
      apiRateLimit: { ...config.apiRateLimit, schedule: 1000 },
    }),
  });
  const emails = createEmailRepository(db);
  const enqueuer = createEmailEnqueuer({ queue, emails });

  const scheduleBody = (senderId: string, overrides: Record<string, unknown> = {}) => ({
    senderId,
    subject: 'Hello',
    bodyHtml: '<p>Hi</p>',
    recipients: ['ada@example.com', 'grace@example.com'],
    startAt: new Date(Date.now() + 3_600_000).toISOString(),
    delaySeconds: 2,
    hourlyLimit: 200,
    ...overrides,
  });

  /** A campaign with `count` stored emails that have no queue job. */
  const pendingCampaign = async (count: number, scheduledAt = new Date(Date.now() + 3_600_000)) => {
    const campaign = await createCampaign(db);
    await db.email.createMany({
      data: Array.from({ length: count }, (_unused, sequence) =>
        buildEmail(campaign, { sequence, scheduledAt, recipient: `lead-${sequence}@example.com` }),
      ),
    });
    return campaign;
  };

  describe('after a schedule request', () => {
    it('makes an email that starts now due immediately', async () => {
      const { agent, user } = await loginAs(app);
      const sender = await createSender(db, { userId: user.id });

      await agent.post(ENDPOINT).send(scheduleBody(sender.id, { startAt: null }));

      const stored = await db.email.findMany({ orderBy: { sequence: 'asc' } });
      const states = await Promise.all(
        stored.map(async (email) => (await queue.getJob(emailJobId(email.id)))?.getState()),
      );
      // No worker is running in this test, so a due job waits; the next is two seconds out.
      expect(states).toEqual(['waiting', 'delayed']);
    });

    it('gives 1,200 emails 1,200 jobs, across several batches', async () => {
      const { agent, user } = await loginAs(app);
      const sender = await createSender(db, { userId: user.id });
      const recipients = Array.from({ length: 1200 }, (_unused, i) => `lead-${i}@example.com`);

      const response = await agent.post(ENDPOINT).send(scheduleBody(sender.id, { recipients }));

      expect(response.status).toBe(201);
      expect(await queue.getJobCounts('delayed')).toEqual({ delayed: 1200 });
      expect(await db.email.count({ where: { enqueuedAt: null } })).toBe(0);
      // Still exactly one HTTP request.
      expect(logs.byEvent('HTTP_REQUEST').filter((line) => line.path === ENDPOINT)).toHaveLength(1);
    });
  });

  describe('enqueuePending', () => {
    it('gives a job to every stored email that lacks one, and marks them', async () => {
      const campaign = await pendingCampaign(5);

      const count = await enqueuer.enqueuePending({ campaignId: campaign.id });

      expect(count).toBe(5);
      expect(await queue.getJobCounts('delayed')).toEqual({ delayed: 5 });
      expect(await db.email.count({ where: { enqueuedAt: null } })).toBe(0);
    });

    it('does nothing the second time', async () => {
      const campaign = await pendingCampaign(5);
      await enqueuer.enqueuePending({ campaignId: campaign.id });

      const count = await enqueuer.enqueuePending({ campaignId: campaign.id });

      expect(count).toBe(0);
      expect(await queue.getJobCounts('delayed')).toEqual({ delayed: 5 });
    });

    it('only touches the campaign it was asked about', async () => {
      const mine = await pendingCampaign(3);
      await pendingCampaign(4);

      await enqueuer.enqueuePending({ campaignId: mine.id });

      expect(await queue.getJobCounts('delayed')).toEqual({ delayed: 3 });
      expect(await db.email.count({ where: { enqueuedAt: null } })).toBe(4);
    });

    it('enqueues only emails that are still scheduled', async () => {
      const campaign = await createCampaign(db);
      const at = new Date();
      const scheduled = await createEmail(db, { campaignId: campaign.id, sequence: 0 });
      await createEmail(db, { campaignId: campaign.id, sequence: 1, ...sentAt(at) });
      await createEmail(db, { campaignId: campaign.id, sequence: 2, ...failedAt(at) });
      await createEmail(db, {
        campaignId: campaign.id,
        sequence: 3,
        status: 'CANCELLED',
        finalizedAt: at,
      });

      const count = await enqueuer.enqueuePending();

      expect(count).toBe(1);
      expect(await queue.getJob(emailJobId(scheduled.id))).toBeDefined();
      expect(await queue.getJobCounts('delayed', 'waiting')).toEqual({ delayed: 1, waiting: 0 });
    });

    it('makes an email whose time has already passed due immediately', async () => {
      const campaign = await pendingCampaign(2, new Date(Date.now() - 3_600_000));

      await enqueuer.enqueuePending({ campaignId: campaign.id });

      expect(await queue.getJobCounts('waiting', 'delayed')).toEqual({ waiting: 2, delayed: 0 });
    });

    it('leaves a job that already exists exactly as it is', async () => {
      const campaign = await pendingCampaign(1);
      await enqueuer.enqueuePending({ campaignId: campaign.id });
      const email = await db.email.findFirstOrThrow();
      const before = await queue.getJob(emailJobId(email.id));
      // Make the row look un-enqueued again, as after a lost update.
      await db.email.updateMany({ data: { enqueuedAt: null } });
      await new Promise((resolve) => setTimeout(resolve, 30));

      await enqueuer.enqueuePending({ campaignId: campaign.id });

      const after = await queue.getJob(emailJobId(email.id));
      // Same creation time and delay: the job was not replaced and its timer was not reset.
      expect(after?.timestamp).toBe(before?.timestamp);
      expect(after?.opts.delay).toBe(before?.opts.delay);
      expect(await queue.getJobCounts('delayed')).toEqual({ delayed: 1 });
      expect((await db.email.findFirstOrThrow()).enqueuedAt).not.toBeNull();
    });

    it('stops between batches when asked to, leaving the database and Redis in agreement', async () => {
      const campaign = await pendingCampaign(1300);
      const abort = new AbortController();
      // Stop as soon as the first batch has been marked.
      const stoppingEmails = {
        ...emails,
        markEnqueued: async (ids: string[], at: Date) => {
          await emails.markEnqueued(ids, at);
          abort.abort();
        },
      };

      const count = await createEmailEnqueuer({ queue, emails: stoppingEmails }).enqueuePending(
        { campaignId: campaign.id },
        { signal: abort.signal },
      );

      expect(count).toBe(500);
      expect(await queue.getJobCounts('delayed')).toEqual({ delayed: 500 });
      expect(await db.email.count({ where: { enqueuedAt: { not: null } } })).toBe(500);

      // The next run finishes the job.
      expect(await enqueuer.enqueuePending({ campaignId: campaign.id })).toBe(800);
      expect(await queue.getJobCounts('delayed')).toEqual({ delayed: 1300 });
    });
  });

  describe('when Redis cannot be reached', () => {
    const unreachable = (): EmailQueue => {
      const connection = createQueueConnection({
        url: 'redis://127.0.0.1:1/1',
        name: 'test-unreachable-producer',
        role: 'producer',
        onError: () => {},
      });
      const broken = createEmailQueue({ connection, attempts: 4 });
      broken.on('error', () => {});
      return broken;
    };

    it('gives up after its time limit instead of waiting forever', async () => {
      const campaign = await pendingCampaign(2);
      const broken = createEmailEnqueuer({ queue: unreachable(), emails, addTimeoutMs: 300 });

      const started = Date.now();
      await expect(broken.enqueuePending({ campaignId: campaign.id })).rejects.toThrow(/timed out/);

      expect(Date.now() - started).toBeLessThan(2000);
      expect(await db.email.count({ where: { enqueuedAt: null } })).toBe(2);
    });
  });
});

describe('a schedule request interrupted between its commit and its enqueue', () => {
  // Lets a test decide when the queue works.
  const real: { enqueuer?: EmailEnqueuer } = {};
  const state = { failures: 0 };
  const flaky: EmailEnqueuer = {
    enqueuePending: (scope, options) => {
      if (state.failures > 0) {
        state.failures -= 1;
        return Promise.reject(new Error('connect ECONNREFUSED 127.0.0.1:6379'));
      }
      if (!real.enqueuer) throw new Error('enqueuer not ready');
      return real.enqueuer.enqueuePending(scope, options);
    },
  };
  const { app, db, queue } = useTestApp({ overrides: { emailEnqueuer: flaky } });
  real.enqueuer = createEmailEnqueuer({ queue, emails: createEmailRepository(db) });

  const body = (senderId: string) => ({
    senderId,
    subject: 'Hello',
    bodyHtml: '<p>Hi</p>',
    recipients: ['ada@example.com', 'grace@example.com', 'alan@example.com'],
    startAt: new Date(Date.now() + 3_600_000).toISOString(),
    delaySeconds: 2,
    hourlyLimit: 200,
  });

  it('answers 503, keeps the emails, and leaks nothing about Redis', async () => {
    const { agent, user } = await loginAs(app);
    const sender = await createSender(db, { userId: user.id });
    state.failures = 1;

    const response = await agent.post('/api/emails/schedule').send(body(sender.id));

    expect(response.status).toBe(503);
    expect(errorOf(response)).toMatchObject({
      code: 'QUEUE_UNAVAILABLE',
      message: expect.stringContaining('nothing will be scheduled twice') as string,
    });
    expect(response.headers['retry-after']).toBe('5');
    expect(response.text).not.toMatch(/ECONNREFUSED|6379/);
    // The campaign is stored; its emails have no jobs yet.
    expect(await db.email.count({ where: { status: 'SCHEDULED', enqueuedAt: null } })).toBe(3);
    expect(await queue.getJobCounts('delayed')).toEqual({ delayed: 0 });
  });

  it('is completed by retrying the same request: one campaign, three jobs', async () => {
    const { agent, user } = await loginAs(app);
    const sender = await createSender(db, { userId: user.id });
    const key = randomUUID();
    const request = body(sender.id);
    state.failures = 1;
    await agent.post('/api/emails/schedule').set('Idempotency-Key', key).send(request).expect(503);

    const retry = await agent
      .post('/api/emails/schedule')
      .set('Idempotency-Key', key)
      .send(request);

    expect(retry.status).toBe(200);
    expect(dataOf<ScheduleResult>(retry)).toMatchObject({ scheduledCount: 3, replayed: true });
    expect(await db.emailCampaign.count()).toBe(1);
    expect(await db.email.count()).toBe(3);
    expect(await db.email.count({ where: { enqueuedAt: null } })).toBe(0);
    expect(await queue.getJobCounts('delayed')).toEqual({ delayed: 3 });
  });

  it('still answers 503 if the queue is down for the retry too, and a later retry succeeds', async () => {
    const { agent, user } = await loginAs(app);
    const sender = await createSender(db, { userId: user.id });
    const key = randomUUID();
    const request = body(sender.id);
    state.failures = 2;

    const statuses: number[] = [];
    for (let i = 0; i < 3; i += 1) {
      statuses.push(
        (await agent.post('/api/emails/schedule').set('Idempotency-Key', key).send(request)).status,
      );
    }

    expect(statuses).toEqual([503, 503, 200]);
    expect(await db.emailCampaign.count()).toBe(1);
    expect(await queue.getJobCounts('delayed')).toEqual({ delayed: 3 });
  });

  it('is completed by the startup repair if nobody retries', async () => {
    const { agent, user } = await loginAs(app);
    const sender = await createSender(db, { userId: user.id });
    state.failures = 1;
    await agent.post('/api/emails/schedule').send(body(sender.id)).expect(503);

    // What the API does once when it starts.
    const repaired = await real.enqueuer?.enqueuePending();

    expect(repaired).toBe(3);
    expect(await queue.getJobCounts('delayed')).toEqual({ delayed: 3 });
  });
});
