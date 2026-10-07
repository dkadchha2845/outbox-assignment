import { beforeEach, describe, expect, it } from 'vitest';
import { createSecretBox } from '../../../src/lib/crypto.js';
import { newId } from '../../../src/lib/ids.js';
import { createEmailRepository } from '../../../src/modules/emails/email.repository.js';
import { createRateLimitEventRepository } from '../../../src/modules/rate-limit/rate-limit-event.repository.js';
import { createSenderRepository } from '../../../src/modules/senders/sender.repository.js';
import type { SlackClient } from '../../../src/modules/slack/client.js';
import { createSlackRepository } from '../../../src/modules/slack/slack.repository.js';
import { rateLimitAlertJobId } from '../../../src/queues/names.js';
import type { RateLimitAlertJob } from '../../../src/queues/notifications.js';
import { createNotificationProcessor } from '../../../src/workers/notifications.processor.js';
import { testConfig } from '../../helpers/config.js';
import { useTestDatabase } from '../../helpers/db.js';
import { createCampaign, createEmail } from '../../helpers/factories.js';
import { captureLogs } from '../../helpers/logs.js';
import { useSlackStub } from '../../helpers/slack-stub.js';

/**
 * The notification processor called directly, with a job made by hand, to put
 * it in situations that are hard to arrange through a queue: the second run of
 * a job that died half way, and a job that finds another's work in progress.
 * The database and the Slack client are real; Slack is the local stand-in.
 */

const HOUR_MS = 3_600_000;

describe('the notification processor', () => {
  const db = useTestDatabase();
  const { slack, stub } = useSlackStub();
  const logs = captureLogs();
  const events = createRateLimitEventRepository(db);
  const connections = createSlackRepository(db, createSecretBox(testConfig().encryptionKey));
  const senders = createSenderRepository(db);

  beforeEach(() => {
    logs.clear();
  });

  const processorWith = (
    options: { slack?: SlackClient | null; released?: string[] } = {},
  ): ReturnType<typeof createNotificationProcessor> =>
    createNotificationProcessor({
      events,
      emails: createEmailRepository(db),
      released: { releasedIn: () => Promise.resolve(options.released ?? []) },
      connections,
      senderEmail: async (userId, senderId) =>
        (await senders.find(userId, senderId))?.email ?? null,
      slack: options.slack === undefined ? slack : options.slack,
      logger: logs.logger,
    });

  /** A sender that has just reached a limit of 2, with `waiting` more emails due this hour. */
  const limitReached = async (waiting: number, options: { connected?: boolean } = {}) => {
    const campaign = await createCampaign(db, { hourlyLimit: 2 });
    const windowStart = Math.floor(Date.now() / HOUR_MS) * HOUR_MS;
    const ids: string[] = [];
    for (let sequence = 0; sequence < waiting + 1; sequence += 1) {
      const email = await createEmail(db, {
        campaignId: campaign.id,
        sequence,
        scheduledAt: new Date(windowStart + 1000 + sequence),
      });
      ids.push(email.id);
    }
    if (options.connected !== false) {
      await connections.save(
        campaign.userId,
        {
          teamId: 'T0STUBTEAM',
          teamName: 'Outbox Labs',
          channelId: 'C0STUB',
          channelName: '#alerts',
          scope: 'incoming-webhook',
          webhookUrl: `${stub().url}/services/T0STUBTEAM/B0STUB/${newId()}`,
          accessToken: 'xoxb-stub-token',
        },
        { ip: null },
      );
    }
    const data = {
      userId: campaign.userId,
      senderId: campaign.senderId,
      // The first email is the one whose send reached the limit.
      emailId: ids[0] ?? '',
      windowStart,
      windowEnd: windowStart + HOUR_MS,
      limit: 2,
    };
    /** The job as BullMQ hands it over on its `run`-th time of being started. */
    const job = (run = 1, id = rateLimitAlertJobId(data.senderId, windowStart)) =>
      ({
        id,
        data,
        attemptsStarted: run,
        attemptsMade: run - 1,
        opts: { attempts: 3 },
      }) as unknown as RateLimitAlertJob;
    return { data, job, emailIds: ids };
  };

  it('posts the alert and records it', async () => {
    const { job } = await limitReached(3);

    const result = await processorWith()(job(), 'token');

    expect(result).toEqual({ outcome: 'sent' });
    expect(stub().webhookRequests).toHaveLength(1);
    expect(stub().webhookRequests[0]?.body.text).toContain('Emails deferred: 3');
    expect(await db.rateLimitEvent.findMany()).toMatchObject([
      { slackStatus: 'SENT', deferredCount: 3 },
    ]);
  });

  describe('the number of emails deferred', () => {
    it('leaves out emails the window released, even if their rows still say scheduled', async () => {
      // Five rows say SCHEDULED. One is the email that reached the limit and
      // one was released just before it: both are on their way, not held back.
      const { job, emailIds } = await limitReached(4);

      await processorWith({ released: emailIds.slice(0, 2) })(job(), 'token');

      expect(stub().webhookRequests[0]?.body.text).toContain('Emails deferred: 3');
    });

    it('leaves out emails planned for after the window ends', async () => {
      const { job, data } = await limitReached(2);
      const later = await createCampaign(db, { senderId: data.senderId });
      await createEmail(db, {
        campaignId: later.id,
        sequence: 0,
        scheduledAt: new Date(data.windowEnd + 1),
      });

      await processorWith()(job(), 'token');

      expect(stub().webhookRequests[0]?.body.text).toContain('Emails deferred: 2');
    });

    it("leaves out other senders' emails", async () => {
      const { job } = await limitReached(2);
      await limitReached(5, { connected: false });

      await processorWith()(job(), 'token');

      expect(stub().webhookRequests[0]?.body.text).toContain('Emails deferred: 2');
    });
  });

  describe('a job that runs again', () => {
    it('does nothing when its first run had already posted and recorded the alert', async () => {
      // The process died after recording SENT and before the job was marked
      // complete, so the queue hands the job out again.
      const { job } = await limitReached(3);
      await processorWith()(job(1), 'token');

      const again = await processorWith()(job(2), 'token');

      expect(again).toEqual({ outcome: 'already_handled', detail: 'SENT' });
      expect(stub().webhookRequests).toHaveLength(1);
    });

    it('carries on when its first run died before posting, and says what the first run counted', async () => {
      const { job, data, emailIds } = await limitReached(3);
      // The first run got as far as recording the event with its count...
      await events.open({
        userId: data.userId,
        senderId: data.senderId,
        windowStart: new Date(data.windowStart),
        windowEnd: new Date(data.windowEnd),
        hourlyLimit: 2,
        deferredCount: 3,
      });
      // ...and by the time of the second, things have moved on.
      await db.email.deleteMany({ where: { id: { in: emailIds.slice(2) } } });

      const result = await processorWith()(job(2), 'token');

      expect(result).toEqual({ outcome: 'sent' });
      expect(stub().webhookRequests).toHaveLength(1);
      expect(stub().webhookRequests[0]?.body.text).toContain('Emails deferred: 3');
    });

    it('does not post again after a run that recorded a failure', async () => {
      const { job } = await limitReached(1);
      stub().failWebhook({ status: 400, body: 'invalid_payload' });
      expect(await processorWith()(job(1), 'token')).toEqual({
        outcome: 'failed',
        detail: 'invalid_payload',
      });

      const again = await processorWith()(job(2), 'token');

      expect(again).toEqual({ outcome: 'already_handled', detail: 'FAILED' });
      expect(stub().webhookRequests).toHaveLength(1);
    });
  });

  describe('another job for the same window', () => {
    it('stops when the first is still at work on it', async () => {
      const { job, data } = await limitReached(3);
      await events.open({
        userId: data.userId,
        senderId: data.senderId,
        windowStart: new Date(data.windowStart),
        windowEnd: new Date(data.windowEnd),
        hourlyLimit: 2,
        deferredCount: 3,
      });

      const result = await processorWith()(job(1, 'some-other-job'), 'token');

      expect(result).toEqual({ outcome: 'already_handled', detail: 'in_progress' });
      expect(stub().webhookRequests).toEqual([]);
    });

    it('stops when the first has finished', async () => {
      const { job } = await limitReached(3);
      await processorWith()(job(1), 'token');

      const result = await processorWith()(job(1, 'some-other-job'), 'token');

      expect(result.outcome).toBe('already_handled');
      expect(stub().webhookRequests).toHaveLength(1);
    });
  });

  describe('nobody to tell', () => {
    it('records the alert as skipped when the user has not connected Slack', async () => {
      const { job } = await limitReached(3, { connected: false });

      const result = await processorWith()(job(), 'token');

      expect(result).toEqual({ outcome: 'skipped', detail: 'not_connected' });
      expect(await db.rateLimitEvent.findMany()).toMatchObject([
        { slackStatus: 'SKIPPED_NOT_CONNECTED', deferredCount: 3 },
      ]);
    });

    it('records the alert as skipped on a server with no Slack credentials, without reading any secret', async () => {
      const { job } = await limitReached(3);

      const result = await processorWith({ slack: null })(job(), 'token');

      expect(result).toEqual({ outcome: 'skipped', detail: 'slack_not_configured' });
      expect(stub().webhookRequests).toEqual([]);
    });

    it('fails without calling Slack when the stored webhook cannot be decrypted', async () => {
      const { job, data } = await limitReached(3);
      // Encrypted under a key this server no longer has.
      const elsewhere = createSlackRepository(db, createSecretBox(Buffer.alloc(32, 9)));
      await elsewhere.save(
        data.userId,
        {
          teamId: 'T0STUBTEAM',
          teamName: 'Outbox Labs',
          channelId: 'C0STUB',
          channelName: '#alerts',
          scope: 'incoming-webhook',
          webhookUrl: `${stub().url}/services/T0STUBTEAM/B0STUB/other`,
          accessToken: 'xoxb-stub-token',
        },
        { ip: null },
      );

      const result = await processorWith()(job(), 'token');

      expect(result).toEqual({ outcome: 'failed', detail: 'stored_webhook_unreadable' });
      expect(stub().webhookRequests).toEqual([]);
      expect(await db.rateLimitEvent.findMany()).toMatchObject([{ slackStatus: 'FAILED' }]);
    });
  });
});
