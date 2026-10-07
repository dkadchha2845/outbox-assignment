import { describe, expect, it } from 'vitest';
import { createSecretBox } from '../../src/lib/crypto.js';
import { createEmailRepository } from '../../src/modules/emails/email.repository.js';
import { createSlackRepository } from '../../src/modules/slack/slack.repository.js';
import { createEmailEnqueuer } from '../../src/queues/enqueue.js';
import { rateLimitAlertJobId } from '../../src/queues/names.js';
import { createRateLimitAlerts } from '../../src/queues/notifications.js';
import { testConfig, testEnv } from '../helpers/config.js';
import { useTestDatabase } from '../helpers/db.js';
import { createCampaign, createEmail } from '../helpers/factories.js';
import { loggedEvents, useProcesses, type RunningProcess } from '../helpers/process.js';
import { useTestNotificationsQueue, useTestQueue, waitFor } from '../helpers/queue.js';
import { useTestRedis } from '../helpers/redis.js';
import { STUB_SLACK_APP, useSlackStub } from '../helpers/slack-stub.js';

/**
 * Task 10.6 — One alert per sender per window, however many workers there are.
 *
 * Three copies of the real worker, `src/worker.ts`, each its own
 * operating-system process running both the email worker and the
 * notifications worker, all going for the same backlog. Each is configured
 * with a Slack app whose API address is a local stand-in for Slack, and what
 * is counted is the HTTP requests that stand-in received.
 *
 * Three things keep it to one, and each is shown to hold on its own in the
 * tests further down:
 *
 *   1. the limiter script marks the window `alerted` for the one send that
 *      filled it, so only one worker is told `limitReached`;
 *   2. the alert's job ID is made from the sender and the window, so a second
 *      add of the same alert is not a second job;
 *   3. the `rate_limit_events` table allows one row per sender per window, so
 *      a second job finds the first one's record and stops.
 *
 * Windows are two seconds long (RATE_LIMIT_WINDOW_MS).
 */

const WINDOW_MS = 2000;
const WORKERS = 3;

describe('one Slack alert per sender per window, across three worker processes', () => {
  const db = useTestDatabase();
  useTestRedis();
  const { queue } = useTestQueue();
  const { queue: notifications } = useTestNotificationsQueue();
  const processes = useProcesses();
  const { stub } = useSlackStub();
  const enqueuer = createEmailEnqueuer({ queue, emails: createEmailRepository(db) });
  const connections = createSlackRepository(db, createSecretBox(testConfig().encryptionKey));

  /** A sender with a backlog of `count` due emails, whose owner has connected Slack. */
  const backlog = async (count: number, hourlyLimit: number) => {
    const campaign = await createCampaign(db, { hourlyLimit, delayMs: 0 });
    for (let sequence = 0; sequence < count; sequence += 1) {
      await createEmail(db, {
        campaignId: campaign.id,
        sequence,
        scheduledAt: new Date(Date.now() - 5000),
      });
    }
    const webhookUrl = `${stub().url}/services/T0STUBTEAM/B${campaign.senderId}/secret`;
    await connections.save(
      campaign.userId,
      {
        teamId: 'T0STUBTEAM',
        teamName: 'Outbox Labs',
        channelId: 'C0STUB',
        channelName: '#alerts',
        scope: 'incoming-webhook',
        webhookUrl,
        accessToken: 'xoxb-stub-token',
      },
      { ip: null },
    );
    return {
      senderId: campaign.senderId,
      userId: campaign.userId,
      webhookPath: new URL(webhookUrl).pathname,
    };
  };

  const startWorkers = async (): Promise<RunningProcess[]> => {
    const started = Array.from({ length: WORKERS }, () =>
      processes.start(
        'src/worker.ts',
        testEnv({
          LOG_LEVEL: 'info',
          MAIL_TRANSPORT: 'stream',
          WORKER_CONCURRENCY: '5',
          RATE_LIMIT_WINDOW_MS: String(WINDOW_MS),
          MIN_SEND_DELAY_MS: '0',
          SLACK_CLIENT_ID: STUB_SLACK_APP.clientId,
          SLACK_CLIENT_SECRET: STUB_SLACK_APP.clientSecret,
          SLACK_REDIRECT_URI: STUB_SLACK_APP.redirectUri,
          SLACK_API_BASE_URL: stub().url,
        }),
      ),
    );
    await Promise.all(started.map((worker) => worker.waitForOutput('WORKER_STARTED', 30_000)));
    return started;
  };

  const allSent = (total: number) =>
    waitFor(async () => (await db.email.count({ where: { status: 'SENT' } })) === total, {
      timeoutMs: 60_000,
      intervalMs: 100,
      what: `all ${total} emails to be sent`,
    });
  const alertsSettled = (count: number) =>
    waitFor(
      async () =>
        (await db.rateLimitEvent.count({ where: { slackStatus: { not: 'PENDING' } } })) === count,
      { timeoutMs: 30_000, what: `${count} alert(s) to be dealt with` },
    );

  it('reaching the limit from three workers posts one alert, and the next window posts a new one', async () => {
    // Limit 6, backlog 15: windows of 6, 6, and 3. The limit is reached twice.
    const sender = await backlog(15, 6);
    await enqueuer.enqueuePending();

    const workers = await startWorkers();
    await allSent(15);
    await alertsSettled(2);
    // Let a third alert arrive, if one is going to.
    await new Promise((resolve) => setTimeout(resolve, 1500));

    // ── What Slack received ──────────────────────────────────────────────────────────
    const received = stub().webhookRequests;
    expect(received).toHaveLength(2);
    expect(received.every((request) => request.path === sender.webhookPath)).toBe(true);
    // Two different windows, one straight after the other.
    const windowsNamed = received.map(
      (request) => /Window: +(\S+)/.exec(request.body.text ?? '')?.[1],
    );
    expect(new Set(windowsNamed).size).toBe(2);

    // ── It really was three processes competing ────────────────────────────────────────
    const sentBy = workers.map((worker) => loggedEvents(worker, 'EMAIL_SENT').length);
    expect(sentBy.reduce((a, b) => a + b, 0)).toBe(15);
    expect(sentBy.filter((count) => count > 0).length).toBeGreaterThanOrEqual(2);
    expect(new Set(workers.map((worker) => worker.child.pid)).size).toBe(WORKERS);

    // ── Layer 1: the limiter told one send per window, across all three ────────────────
    const reached = workers.flatMap((worker) => loggedEvents(worker, 'SENDER_LIMIT_REACHED'));
    expect(reached).toHaveLength(2);
    expect(new Set(reached.map((line) => line.windowStart)).size).toBe(2);

    // ── Layer 3: one record per window ────────────────────────────────────────────────
    const events = await db.rateLimitEvent.findMany({ orderBy: { windowStart: 'asc' } });
    expect(events.map((event) => event.slackStatus)).toEqual(['SENT', 'SENT']);
    expect((events[1]?.windowStart.getTime() ?? 0) - (events[0]?.windowStart.getTime() ?? 0)).toBe(
      WINDOW_MS,
    );
    expect(events.map((event) => event.deferredCount)).toEqual([9, 3]);

    // ── And one alert was posted by one process, not three ─────────────────────────────
    const posted = workers.flatMap((worker) => loggedEvents(worker, 'SLACK_ALERT_SENT'));
    expect(posted).toHaveLength(2);
  }, 120_000);

  it('keeps each sender to its own alert when several reach their limits together', async () => {
    const first = await backlog(4, 2);
    const second = await backlog(6, 3);
    await enqueuer.enqueuePending();

    await startWorkers();
    await allSent(10);
    await alertsSettled(4);
    await new Promise((resolve) => setTimeout(resolve, 1500));

    // Each sender: two full windows, so two alerts, to its own owner's webhook.
    const paths = stub().webhookRequests.map((request) => request.path);
    expect(paths.filter((path) => path === first.webhookPath)).toHaveLength(2);
    expect(paths.filter((path) => path === second.webhookPath)).toHaveLength(2);
    expect(paths).toHaveLength(4);
  }, 120_000);

  it('layers 2 and 3: the same alert raised by every worker at once is still one message', async () => {
    // What would happen if the limiter's mark were lost (Redis restarted
    // without persistence, say) and every worker were told `limitReached`
    // for the same window: the same alert is added again and again.
    const sender = await backlog(0, 6);
    const windowStart = Math.floor(Date.now() / WINDOW_MS) * WINDOW_MS;
    const data = {
      userId: sender.userId,
      senderId: sender.senderId,
      emailId: '00000000-0000-7000-8000-000000000000',
      windowStart,
      windowEnd: windowStart + WINDOW_MS,
      limit: 6,
    };
    await startWorkers();

    // Layer 2: the same alert raised twenty times over is one job.
    const alerts = createRateLimitAlerts({ queue: notifications });
    await Promise.all(Array.from({ length: 20 }, () => alerts.limitReached(data)));
    const jobId = rateLimitAlertJobId(sender.senderId, windowStart);
    expect(
      await notifications.getJobCountByTypes('waiting', 'active', 'completed', 'delayed'),
    ).toBe(1);
    await alertsSettled(1);
    expect(stub().webhookRequests).toHaveLength(1);
    expect(await notifications.getCompletedCount()).toBe(1);

    // Layer 3, after the fact: jobs that get past that, under other IDs, find
    // the record and stop.
    await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        notifications.add('rate-limit-alert', data, { jobId: `${jobId}-again-${i}` }),
      ),
    );
    await waitFor(async () => (await notifications.getCompletedCount()) === 11, {
      timeoutMs: 20_000,
      what: 'the repeated alert jobs to finish',
    });

    expect(stub().webhookRequests).toHaveLength(1);
    expect(await db.rateLimitEvent.count()).toBe(1);
  }, 120_000);

  it('layer 3 alone: different jobs for one window, racing across three workers, post once', async () => {
    // No help from the limiter and none from the job ID: ten separate jobs
    // for the same window, taken by six notification slots in three
    // processes at the same moment. The database row is all that is left.
    const sender = await backlog(0, 6);
    const windowStart = Math.floor(Date.now() / WINDOW_MS) * WINDOW_MS;
    const data = {
      userId: sender.userId,
      senderId: sender.senderId,
      emailId: '00000000-0000-7000-8000-000000000000',
      windowStart,
      windowEnd: windowStart + WINDOW_MS,
      limit: 6,
    };
    await notifications.addBulk(
      Array.from({ length: 10 }, (_, i) => ({
        name: 'rate-limit-alert',
        data,
        opts: { jobId: `racing-${i}` },
      })),
    );

    const workers = await startWorkers();
    await waitFor(async () => (await notifications.getCompletedCount()) === 10, {
      timeoutMs: 20_000,
      what: 'the ten racing jobs to finish',
    });

    expect(stub().webhookRequests).toHaveLength(1);
    expect(await db.rateLimitEvent.findMany()).toMatchObject([{ slackStatus: 'SENT' }]);
    expect(workers.flatMap((worker) => loggedEvents(worker, 'SLACK_ALERT_SENT'))).toHaveLength(1);
  }, 120_000);
});
