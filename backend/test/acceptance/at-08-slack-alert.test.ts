import type TestAgent from 'supertest/lib/agent.js';
import { describe, expect, it } from 'vitest';
import type { ScheduleResult } from '../../src/modules/campaigns/schedule.service.js';
import { createRateLimitAlerts } from '../../src/queues/notifications.js';
import { useTestApp } from '../helpers/app.js';
import { loginAs, twoUsers } from '../helpers/auth.js';
import { testConfig } from '../helpers/config.js';
import { createSender } from '../helpers/factories.js';
import { dataOf } from '../helpers/http.js';
import { atStartOfNextWindow, useTestLimiters } from '../helpers/limiter.js';
import { useTestNotificationsQueue, waitFor } from '../helpers/queue.js';
import { useSlackStub } from '../helpers/slack-stub.js';
import { recordingTransport } from '../helpers/transport.js';
import { useTestNotificationWorkers, useTestWorkers } from '../helpers/worker.js';

/**
 * AT-8 — The Slack alert when a sender reaches its hourly limit.
 *
 *   AT-8a  Slack connected, limit reached: exactly one alert for the window.
 *   AT-8c  Slack not connected, limit reached: no call to Slack; emails
 *          continue; no errors.
 *
 * Everything on our side is real: the API, both queues, the email worker with
 * the real limiter, the notifications worker, the Slack client. Slack itself
 * is a local stand-in, so these tests prove what we send and how we handle
 * each answer. They do not prove that Slack accepts it.
 *
 *   AT-8b  A real message in a real channel. By hand, with a real workspace,
 *          recorded in docs/QA_CHECKLIST.md. Not this file.
 *
 * Windows are two seconds long (RATE_LIMIT_WINDOW_MS).
 */

const WINDOW_MS = 2000;

describe('AT-8: the Slack alert for a sender that reaches its hourly limit', () => {
  const { slack, stub } = useSlackStub();
  const { app, db, redis, config, logs } = useTestApp({
    configure: () =>
      testConfig({ RATE_LIMIT_WINDOW_MS: String(WINDOW_MS), MIN_SEND_DELAY_MS: '0' }),
    overrides: { slack },
  });
  const { queue: notifications } = useTestNotificationsQueue();
  const emailWorkers = useTestWorkers({ db, logger: logs.logger });
  const notificationWorkers = useTestNotificationWorkers({ db, config, logger: logs.logger });
  const limiters = useTestLimiters();

  /** The email worker and the notifications worker, as the worker process runs them. */
  const startWorkers = async (
    options: { alerts?: Parameters<typeof emailWorkers.start>[0]['alerts'] } = {},
  ) => {
    const transport = recordingTransport();
    await emailWorkers.start({
      transport,
      concurrency: 1,
      limiter: limiters.create({ windowMs: WINDOW_MS }),
      sendingLimits: config.sending,
      alerts: options.alerts ?? createRateLimitAlerts({ queue: notifications }),
    });
    await notificationWorkers.start({ slack });
    return transport;
  };

  const connectSlack = async (agent: TestAgent, channel = '#reachinbox-alerts') => {
    const started = await agent.get('/api/slack/connect');
    const url = started.headers.location ?? '';
    const code = stub().approve(url, { channel });
    await agent
      .get('/api/slack/callback')
      .query({ code, state: new URL(url).searchParams.get('state') });
    const issued = stub().lastInstallation();
    if (!issued) throw new Error('the stub issued no installation');
    return issued;
  };

  /** Schedules `count` emails, a tenth of a second apart, with the given hourly limit. */
  const schedule = async (agent: TestAgent, userId: string, count: number, hourlyLimit: number) => {
    const sender = await createSender(db, {
      userId,
      email: `sender-${userId.slice(0, 8)}@ethereal.email`,
    });
    const response = await agent.post('/api/emails/schedule').send({
      senderId: sender.id,
      subject: 'Meeting follow-up',
      bodyHtml: '<p>Hi, just following up.</p>',
      recipients: Array.from({ length: count }, (_, i) => `lead-${i}@example.com`),
      delaySeconds: 0.1,
      hourlyLimit,
    });
    expect(response.status).toBe(201);
    return { sender, campaignId: dataOf<ScheduleResult>(response).campaignId };
  };

  const allSent = (count: number) =>
    waitFor(async () => (await db.email.count({ where: { status: 'SENT' } })) === count, {
      timeoutMs: 20_000,
      what: `${count} emails to be sent`,
    });
  /** Every alert job has finished, one way or another. */
  const alertsSettled = (count: number) =>
    waitFor(
      async () =>
        (await db.rateLimitEvent.count({ where: { slackStatus: { not: 'PENDING' } } })) === count,
      { timeoutMs: 20_000, what: `${count} alert(s) to be dealt with` },
    );

  describe('AT-8a: Slack connected', () => {
    it('posts exactly one alert for the window, with the documented content', async () => {
      const { agent, user } = await loginAs(app);
      const issued = await connectSlack(agent);
      await startWorkers();
      const firstWindow = await atStartOfNextWindow(redis, WINDOW_MS);

      // Three emails, two allowed per window: the limit is reached once.
      const { sender } = await schedule(agent, user.id, 3, 2);
      await allSent(3);
      await alertsSettled(1);
      // Time for a second alert to arrive, if one were going to.
      await new Promise((resolve) => setTimeout(resolve, 500));

      // ── Exactly one request, to the webhook of the channel the user picked ────────
      expect(stub().webhookRequests).toHaveLength(1);
      const [alert] = stub().webhookRequests;
      expect(`${stub().url}${alert?.path}`).toBe(issued.webhookUrl);

      // ── With the documented content ────────────────────────────────────────────────
      const start = new Date(firstWindow).toISOString().slice(11, 19);
      const end = new Date(firstWindow + WINDOW_MS).toISOString().slice(11, 19);
      expect(alert?.body.text).toBe(
        [
          'ReachInbox alert: hourly sending limit reached',
          '',
          `Sender:          ${sender.email}`,
          'Hourly limit:    2',
          `Window:          ${start}–${end} UTC`,
          // The third email was planned for this window and is waiting for the next.
          'Emails deferred: 1',
          '',
          `Sending resumes automatically at ${end} UTC. No emails were dropped.`,
        ].join('\n'),
      );
      expect(alert?.body.blocks).toHaveLength(3);

      // ── And recorded ─────────────────────────────────────────────────────────────
      expect(await db.rateLimitEvent.findMany()).toMatchObject([
        {
          userId: user.id,
          senderId: sender.id,
          windowStart: new Date(firstWindow),
          windowEnd: new Date(firstWindow + WINDOW_MS),
          hourlyLimit: 2,
          deferredCount: 1,
          slackStatus: 'SENT',
          slackError: null,
        },
      ]);
      const status = dataOf<{ lastNotifiedAt: string | null }>(
        await agent.get('/api/slack/status'),
      );
      expect(status.lastNotifiedAt).not.toBeNull();
      expect(logs.byEvent('SLACK_ALERT_SENT')).toHaveLength(1);
    }, 40_000);

    it('posts one alert in each window that reaches the limit', async () => {
      const { agent, user } = await loginAs(app);
      await connectSlack(agent);
      await startWorkers();
      await atStartOfNextWindow(redis, WINDOW_MS);

      // 2, 2, 1: the limit is reached in the first two windows and not in the third.
      await schedule(agent, user.id, 5, 2);
      await allSent(5);
      await alertsSettled(2);

      expect(stub().webhookRequests).toHaveLength(2);
      const windows = (await db.rateLimitEvent.findMany({ orderBy: { windowStart: 'asc' } })).map(
        (event) => event.windowStart.getTime(),
      );
      expect((windows[1] ?? 0) - (windows[0] ?? 0)).toBe(WINDOW_MS);
      // Three were waiting when the first window filled, one when the second did.
      expect(
        stub().webhookRequests.map(
          (request) => /Emails deferred: (\d+)/.exec(request.body.text ?? '')?.[1],
        ),
      ).toEqual(['3', '1']);
    }, 40_000);

    it('sends the alert to the owner of the sender, and to nobody else', async () => {
      const { alice, bob } = await twoUsers(app);
      const alices = await connectSlack(alice.agent, '#alice');
      await connectSlack(bob.agent, '#bob');
      await startWorkers();
      await atStartOfNextWindow(redis, WINDOW_MS);

      await schedule(alice.agent, alice.user.id, 2, 2);
      await allSent(2);
      await alertsSettled(1);

      expect(stub().webhookRequests.map((request) => `${stub().url}${request.path}`)).toEqual([
        alices.webhookUrl,
      ]);
    }, 40_000);
  });

  describe('AT-8c: Slack not connected', () => {
    it('makes no call to Slack, sends every email, and reports no error', async () => {
      const { agent, user } = await loginAs(app);
      const transport = await startWorkers();
      await atStartOfNextWindow(redis, WINDOW_MS);

      await schedule(agent, user.id, 3, 2);
      await allSent(3);
      await alertsSettled(1);

      // No call to Slack.
      expect(stub().webhookRequests).toEqual([]);
      // Emails continue.
      expect(transport.sends).toHaveLength(3);
      expect(await db.email.count({ where: { status: 'FAILED' } })).toBe(0);
      // No errors: the alert was skipped, on the record, as a normal outcome.
      expect(await db.rateLimitEvent.findMany()).toMatchObject([
        { slackStatus: 'SKIPPED_NOT_CONNECTED' },
      ]);
      expect(logs.byEvent('SLACK_ALERT_SKIPPED')).toMatchObject([
        { reason: 'not_connected', level: 'info' },
      ]);
      expect(logs.lines().filter((line) => line.level === 'error')).toEqual([]);
    }, 40_000);
  });

  describe('connecting and disconnecting take effect at once', () => {
    it('a user who connects between two windows gets the alert for the second', async () => {
      const { agent, user } = await loginAs(app);
      await startWorkers();
      await atStartOfNextWindow(redis, WINDOW_MS);
      await schedule(agent, user.id, 5, 2);

      // The first window fills with nobody connected.
      await alertsSettled(1);
      expect(stub().webhookRequests).toEqual([]);
      // The user connects. Nothing is restarted.
      await connectSlack(agent);

      await allSent(5);
      await alertsSettled(2);
      expect(stub().webhookRequests).toHaveLength(1);
      expect(
        (await db.rateLimitEvent.findMany({ orderBy: { windowStart: 'asc' } })).map(
          (e) => e.slackStatus,
        ),
      ).toEqual(['SKIPPED_NOT_CONNECTED', 'SENT']);
    }, 40_000);

    it('a user who disconnects gets no more alerts', async () => {
      const { agent, user } = await loginAs(app);
      await connectSlack(agent);
      await startWorkers();
      await atStartOfNextWindow(redis, WINDOW_MS);
      await schedule(agent, user.id, 5, 2);
      await alertsSettled(1);
      expect(stub().webhookRequests).toHaveLength(1);

      await agent.post('/api/slack/disconnect');

      await allSent(5);
      await alertsSettled(2);
      expect(stub().webhookRequests).toHaveLength(1);
    }, 40_000);
  });

  describe('when Slack does not cooperate', () => {
    it('emails are sent just the same while Slack is down, and the failure is recorded', async () => {
      const { agent, user } = await loginAs(app);
      await connectSlack(agent);
      stub().failWebhook({ status: 503, body: 'internal_error' }, 10);
      const transport = await startWorkers();
      const firstWindow = await atStartOfNextWindow(redis, WINDOW_MS);

      const { campaignId } = await schedule(agent, user.id, 3, 2);
      await allSent(3);
      await alertsSettled(1);

      // Emails: all sent, each once, none failed, none late beyond its window.
      expect(transport.sends).toHaveLength(3);
      const emails = await db.email.findMany({
        where: { campaignId },
        orderBy: { sequence: 'asc' },
      });
      expect(emails.map((email) => [email.status, email.attemptCount])).toEqual(
        Array(3).fill(['SENT', 1]),
      );
      const released = logs.byEvent('EMAIL_SEND_RELEASED').map((line) => line.windowStart);
      expect(released).toEqual([firstWindow, firstWindow, firstWindow + WINDOW_MS]);

      // The alert: tried three times, then recorded as failed.
      expect(stub().webhookRequests).toHaveLength(3);
      expect(await db.rateLimitEvent.findFirstOrThrow()).toMatchObject({
        slackStatus: 'FAILED',
        slackError: 'internal_error (after 3 attempts)',
      });
      // The connection is still there, and says what last went wrong.
      expect(dataOf(await agent.get('/api/slack/status'))).toMatchObject({
        connected: true,
        status: 'active',
        lastError: 'internal_error',
      });
    }, 40_000);

    it('tries again after the pause Slack asks for with a 429, and then delivers', async () => {
      const { agent, user } = await loginAs(app);
      await connectSlack(agent);
      stub().failWebhook({ status: 429, body: 'rate_limited', retryAfter: 1 });
      await startWorkers();
      await atStartOfNextWindow(redis, WINDOW_MS);
      const startedAt = Date.now();

      await schedule(agent, user.id, 2, 2);
      await alertsSettled(1);

      expect(stub().webhookRequests).toHaveLength(2);
      expect(await db.rateLimitEvent.findFirstOrThrow()).toMatchObject({ slackStatus: 'SENT' });
      // Not before the second Slack asked for.
      expect(Date.now() - startedAt).toBeGreaterThanOrEqual(1000);
    }, 40_000);

    it('marks the connection revoked when Slack says the webhook is gone, and stops trying', async () => {
      const { agent, user } = await loginAs(app);
      await connectSlack(agent);
      stub().failWebhook({ status: 404, body: 'no_service' });
      await startWorkers();
      await atStartOfNextWindow(redis, WINDOW_MS);

      await schedule(agent, user.id, 5, 2);
      await allSent(5);
      await alertsSettled(2);

      // One request, refused. No retry, and no attempt at all in the next window.
      expect(stub().webhookRequests).toHaveLength(1);
      expect(
        (await db.rateLimitEvent.findMany({ orderBy: { windowStart: 'asc' } })).map((e) => [
          e.slackStatus,
          e.slackError,
        ]),
      ).toEqual([
        ['FAILED', 'no_service'],
        ['SKIPPED_NOT_CONNECTED', null],
      ]);
      // The dashboard is told to offer "reconnect".
      expect(dataOf(await agent.get('/api/slack/status'))).toMatchObject({
        connected: true,
        status: 'revoked',
        lastError: 'no_service',
      });
    }, 40_000);

    it('sends the email even if the alert cannot so much as be queued', async () => {
      const { agent, user } = await loginAs(app);
      await connectSlack(agent);
      const transport = await startWorkers({
        alerts: { limitReached: () => Promise.reject(new Error('Redis is not answering')) },
      });
      await atStartOfNextWindow(redis, WINDOW_MS);

      await schedule(agent, user.id, 3, 2);
      await allSent(3);

      expect(transport.sends).toHaveLength(3);
      expect(await db.email.count({ where: { status: 'SENT', attemptCount: 1 } })).toBe(3);
      expect(logs.byEvent('SLACK_ALERT_FAILED')).toMatchObject([{ reason: 'could_not_enqueue' }]);
      expect(stub().webhookRequests).toEqual([]);
    }, 40_000);
  });

  it('never writes the webhook address to the log, whatever happens to the alert', async () => {
    const { agent, user } = await loginAs(app);
    const issued = await connectSlack(agent);
    stub().failWebhook({ status: 500, body: 'internal_error' });
    await startWorkers();
    await atStartOfNextWindow(redis, WINDOW_MS);

    await schedule(agent, user.id, 2, 2);
    await alertsSettled(1);

    expect(logs.raw()).not.toContain(issued.webhookUrl);
    expect(logs.raw()).not.toContain(issued.accessToken);
    expect(logs.raw()).not.toContain('/services/');
  }, 40_000);
});
