import { describe, expect, it } from 'vitest';
import type { ScheduleResult } from '../../src/modules/campaigns/schedule.service.js';
import { createEmailRepository } from '../../src/modules/emails/email.repository.js';
import { createEmailEnqueuer } from '../../src/queues/enqueue.js';
import { emailJobId } from '../../src/queues/names.js';
import { useTestApp } from '../helpers/app.js';
import { loginAs } from '../helpers/auth.js';
import { testConfig, testEnv } from '../helpers/config.js';
import { createCampaign, createEmail } from '../helpers/factories.js';
import { dataOf } from '../helpers/http.js';
import { atStartOfNextWindow, useTestLimiters } from '../helpers/limiter.js';
import { kill, loggedEvents, useProcesses } from '../helpers/process.js';
import { waitFor } from '../helpers/queue.js';
import { createLocalSmtpSender, localSmtpTransport } from '../helpers/smtp-sender.js';
import { useSmtpServer } from '../helpers/smtp-server.js';
import { useTestWorkers } from '../helpers/worker.js';

/**
 * AT-5 — The hourly limit.
 *
 *   Limit 2 per window, 5 emails.
 *   Expected: 2 are sent in the first window, 2 in the second, 1 in the third.
 *   None is lost.
 *
 * "Hour" here is two seconds: the window length is a setting
 * (RATE_LIMIT_WINDOW_MS) and nothing in the code knows it is normally an hour.
 * The emails are scheduled through the API with an hourly limit of 2, exactly
 * as the compose form would send it. A real worker sends them over SMTP to a
 * local mail server.
 *
 * An email that does not fit in a window is not failed and not dropped. It
 * stays SCHEDULED, its row says when it has been moved to, and it is sent then.
 */

const WINDOW_MS = 2000;
const DELAY_MS = 100;
const RECIPIENTS = ['one', 'two', 'three', 'four', 'five'].map((name) => `${name}@example.com`);

describe('AT-5: emails over the hourly limit are moved to the next window, not lost', () => {
  const { app, db, redis, queue, config, logs } = useTestApp({
    configure: () =>
      testConfig({ RATE_LIMIT_WINDOW_MS: String(WINDOW_MS), MIN_SEND_DELAY_MS: '0' }),
  });
  const workers = useTestWorkers({ db, logger: logs.logger });
  const limiters = useTestLimiters();
  const server = useSmtpServer();

  const startWorker = (concurrency = 5) =>
    workers.start({
      transport: localSmtpTransport(config),
      concurrency,
      limiter: limiters.create({ windowMs: config.sending.windowMs }),
      sendingLimits: config.sending,
    });

  const scheduleFive = async () => {
    const { agent, user } = await loginAs(app);
    const sender = await createLocalSmtpSender(db, config, server(), { userId: user.id });
    const response = await agent.post('/api/emails/schedule').send({
      senderId: sender.id,
      subject: 'Meeting follow-up',
      bodyHtml: '<p>Hi, just following up.</p>',
      recipients: RECIPIENTS,
      // A tenth of a second between emails. With no delay at all, two emails
      // moved to the same instant could go in either order.
      delaySeconds: DELAY_MS / 1000,
      hourlyLimit: 2,
    });
    expect(response.status).toBe(201);
    return { agent, campaignId: dataOf<ScheduleResult>(response).campaignId };
  };

  /** Each release the workers logged: who, when, and in which window. */
  const releases = () =>
    logs
      .byEvent('EMAIL_SEND_RELEASED')
      .map((line) => ({
        emailId: line.emailId as string,
        releasedAt: line.releasedAt as number,
        windowStart: line.windowStart as number,
      }))
      .sort((a, b) => a.releasedAt - b.releasedAt);

  it('sends 2, 2, 1 across three windows, and all five arrive', async () => {
    // One sending slot, so that the order of sends is exact and can be
    // asserted. (All five are due in the same millisecond here. What order
    // means with several slots is measured in order-preservation.test.ts.)
    await startWorker(1);
    const firstWindow = await atStartOfNextWindow(redis, WINDOW_MS);
    const { agent, campaignId } = await scheduleFive();
    const emails = await db.email.findMany({ where: { campaignId }, orderBy: { sequence: 'asc' } });

    // ── During the first window ─────────────────────────────────────────────────────
    await waitFor(async () => (await db.email.count({ where: { status: 'SENT' } })) === 2, {
      what: 'the first two emails to be sent',
    });
    await waitFor(
      async () => (await db.email.count({ where: { deferredUntil: { not: null } } })) === 3,
      {
        what: 'the other three to be marked as moved',
      },
    );
    const waiting = await db.email.findMany({
      where: { campaignId, status: 'SCHEDULED' },
      orderBy: { sequence: 'asc' },
    });
    // Three are waiting. Not failed, not claimed, no attempt used: only moved.
    expect(waiting.map((row) => row.recipient)).toEqual(RECIPIENTS.slice(2));
    expect(waiting.every((row) => row.attemptCount === 0 && row.failureCode === null)).toBe(true);
    // Each says when it has been moved to: two to the next window, one to the one after.
    expect(waiting.map((row) => (row.deferredUntil?.getTime() ?? 0) - firstWindow)).toEqual([
      WINDOW_MS,
      WINDOW_MS + DELAY_MS,
      2 * WINDOW_MS,
    ]);
    // Their jobs are in Redis's delayed set, not held by a worker.
    for (const row of waiting) {
      expect(await queue.getJobState(emailJobId(row.id))).toBe('delayed');
    }
    // And that is what the dashboard is told.
    const listed = dataOf<{ id: string; status: string; deferredUntil: string | null }[]>(
      await agent.get('/api/emails/scheduled'),
    );
    expect(listed.map((item) => [item.status, item.deferredUntil])).toEqual(
      waiting.map((row) => ['scheduled', row.deferredUntil?.toISOString()]),
    );
    expect(server().accepted).toHaveLength(2);

    // ── When it is over ─────────────────────────────────────────────────────────────
    await waitFor(async () => (await db.email.count({ where: { status: 'SENT' } })) === 5, {
      timeoutMs: 15_000,
      what: 'all five emails to be sent',
    });

    // 2, 2, 1, in three consecutive windows.
    const released = releases();
    const windows = released.map((release) => (release.windowStart - firstWindow) / WINDOW_MS);
    expect(windows).toEqual([0, 0, 1, 1, 2]);
    // In the order they were scheduled.
    expect(released.map((release) => release.emailId)).toEqual(emails.map((email) => email.id));

    // None lost, none twice: the mail server has each recipient's message once.
    expect(
      server()
        .accepted.map((message) => message.to[0])
        .sort(),
    ).toEqual([...RECIPIENTS].sort());
    expect(server().bodiesReceived()).toBe(5);
    const rows = await db.email.findMany({ where: { campaignId }, orderBy: { sequence: 'asc' } });
    expect(rows.every((row) => row.status === 'SENT' && row.attemptCount === 1)).toBe(true);
    expect(await db.email.count({ where: { status: 'FAILED' } })).toBe(0);
    // A moved email was released when it was moved to, not before. Both times
    // are the limiter's (Redis's clock). The row's own `sentAt` is this
    // machine's clock, which need not agree with Redis's to the millisecond.
    for (const row of rows.slice(2)) {
      const release = released.find((candidate) => candidate.emailId === row.id);
      expect(release?.releasedAt).toBeGreaterThanOrEqual(row.deferredUntil?.getTime() ?? Infinity);
    }

    // What was logged: three moves, and the limit reached in the two full windows.
    expect(logs.byEvent('EMAIL_RESCHEDULED')).toHaveLength(3);
    expect(logs.byEvent('SENDER_LIMIT_REACHED')).toHaveLength(2);
    expect(logs.byEvent('EMAIL_FAILED')).toEqual([]);
    expect(logs.byEvent('EMAIL_RETRY_SCHEDULED')).toEqual([]);
    expect(dataOf(await agent.get('/api/emails/counts'))).toMatchObject({
      scheduled: 0,
      sent: 5,
      failed: 0,
    });
  }, 30_000);

  it('holds with three workers going for the same five emails', async () => {
    for (let i = 0; i < 3; i += 1) await startWorker();
    const firstWindow = await atStartOfNextWindow(redis, WINDOW_MS);
    await scheduleFive();

    await waitFor(async () => (await db.email.count({ where: { status: 'SENT' } })) === 5, {
      timeoutMs: 15_000,
      what: 'all five emails to be sent',
    });

    const perWindow = [0, 0, 0];
    for (const release of releases()) {
      perWindow[(release.windowStart - firstWindow) / WINDOW_MS]! += 1;
    }
    expect(perWindow).toEqual([2, 2, 1]);
    expect(server().bodiesReceived()).toBe(5);
  }, 30_000);
});

describe('AT-5 with the worker as its own process, killed while emails are waiting', () => {
  const { db, redis, queue } = useTestApp();
  const processes = useProcesses();
  const enqueuer = createEmailEnqueuer({ queue, emails: createEmailRepository(db) });

  const startWorker = async () => {
    const worker = processes.start(
      'src/worker.ts',
      testEnv({
        LOG_LEVEL: 'info',
        MAIL_TRANSPORT: 'stream',
        MIN_SEND_DELAY_MS: '0',
        // The setting, not a test hook: this is how a deployment would shorten the window.
        RATE_LIMIT_WINDOW_MS: '3000',
      }),
    );
    await worker.waitForOutput('WORKER_STARTED');
    return worker;
  };

  it('the moved emails are still sent, in their windows, by the worker that replaces it', async () => {
    const campaign = await createCampaign(db, { hourlyLimit: 2, delayMs: 0 });
    for (let sequence = 0; sequence < 5; sequence += 1) {
      await createEmail(db, {
        campaignId: campaign.id,
        sequence,
        scheduledAt: new Date(Date.now() - 1000),
      });
    }
    const firstWindow = await atStartOfNextWindow(redis, 3000);
    await enqueuer.enqueuePending();

    const first = await startWorker();
    await waitFor(
      async () =>
        (await db.email.count({ where: { status: 'SENT' } })) === 2 &&
        (await db.email.count({ where: { deferredUntil: { not: null } } })) === 3,
      { what: 'two sent and three moved' },
    );
    // The worker dies. What it knew about the three waiting emails dies with it.
    expect(await kill(first)).toBe('SIGKILL');
    expect(await queue.getJobCounts('delayed')).toEqual({ delayed: 3 });

    const second = await startWorker();
    await waitFor(async () => (await db.email.count({ where: { status: 'SENT' } })) === 5, {
      timeoutMs: 20_000,
      what: 'all five emails to be sent',
    });

    // The second worker never saw the first three decisions, and still sent
    // two in the second window and one in the third: the plan was in Redis.
    const later = loggedEvents(second, 'EMAIL_SEND_RELEASED').map(
      (line) => ((line.windowStart as number) - firstWindow) / 3000,
    );
    expect(later.sort()).toEqual([1, 1, 2]);
    expect(loggedEvents(first, 'EMAIL_SEND_RELEASED')).toHaveLength(2);
    expect(await db.email.count({ where: { status: 'SENT', attemptCount: 1 } })).toBe(5);
  }, 60_000);
});
