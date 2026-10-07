import type TestAgent from 'supertest/lib/agent.js';
import { describe, expect, it } from 'vitest';
import type { ScheduleResult } from '../../src/modules/campaigns/schedule.service.js';
import { INDEX_CAMPAIGN_JOB, indexCampaignJobId } from '../../src/queues/names.js';
import { createSearchIndexJobs } from '../../src/queues/search-index.js';
import { useTestApp } from '../helpers/app.js';
import { loginAs } from '../helpers/auth.js';
import { testConfig } from '../helpers/config.js';
import { createSender } from '../helpers/factories.js';
import { dataOf } from '../helpers/http.js';
import { atStartOfNextWindow, useTestLimiters } from '../helpers/limiter.js';
import { waitFor } from '../helpers/queue.js';
import { useTestSearch } from '../helpers/search.js';
import { permanent, recordingTransport } from '../helpers/transport.js';
import { useTestSearchIndexWorkers, useTestWorkers } from '../helpers/worker.js';

/**
 * Tasks 11.3 and 11.4 — The search index follows the emails.
 *
 * Everything is real: the API, PostgreSQL, both queues and their workers, and
 * Elasticsearch. Only the mail transport is a recorder, because what is under
 * test is what the index holds after a send, not the send.
 */

const WINDOW_MS = 2000;

describe('the search index follows the emails', () => {
  const { app, db, redis, config, searchIndexQueue, logs } = useTestApp({
    configure: () =>
      testConfig({ RATE_LIMIT_WINDOW_MS: String(WINDOW_MS), MIN_SEND_DELAY_MS: '0' }),
  });
  // A second application whose search-index queue cannot be reached.
  const withoutIndexQueue = useTestApp({
    configure: () => testConfig({ MIN_SEND_DELAY_MS: '0' }),
    overrides: {
      searchIndexJobs: {
        campaignScheduled: () => Promise.reject(new Error('Redis is not answering')),
        emailsChanged: () => Promise.reject(new Error('Redis is not answering')),
      },
    },
  });

  const search = useTestSearch();
  const emailWorkers = useTestWorkers({ db, logger: logs.logger });
  const indexWorkers = useTestSearchIndexWorkers({ db, logger: logs.logger });
  const limiters = useTestLimiters();

  const startIndexWorker = () => indexWorkers.start({ client: search.client, alias: search.alias });
  const indexJobsDone = () =>
    waitFor(
      async () => {
        const counts = await searchIndexQueue.getJobCounts('waiting', 'active', 'delayed');
        return (counts.waiting ?? 0) + (counts.active ?? 0) + (counts.delayed ?? 0) === 0;
      },
      { timeoutMs: 30_000, what: 'the search-index queue to drain' },
    );

  const schedule = async (
    agent: TestAgent,
    userId: string,
    body: Record<string, unknown>,
    key?: string,
  ) => {
    const sender = await createSender(db, { userId });
    const request = agent.post('/api/emails/schedule');
    if (key) void request.set('Idempotency-Key', key);
    const response = await request.send({
      senderId: sender.id,
      subject: 'Meeting follow-up',
      bodyHtml: '<p>Hi, just <b>following up</b>.</p>',
      delaySeconds: 0,
      hourlyLimit: 200,
      ...body,
    });
    expect(response.status).toBe(201);
    return { sender, campaignId: dataOf<ScheduleResult>(response).campaignId };
  };

  const documentsOf = async (campaignId: string) => {
    await search.refresh();
    const found = await search.client.search<Record<string, unknown>>({
      index: search.alias,
      query: { term: { campaignId } },
      sort: [{ scheduledAt: 'asc' }],
      size: 100,
    });
    return found.hits.hits.map((hit) => hit._source ?? {});
  };

  describe('Task 11.3: scheduling', () => {
    it('puts all 1,000 emails of a campaign in the index, from one job', async () => {
      const { agent, user } = await loginAs(app);
      await startIndexWorker();
      const recipients = Array.from({ length: 1000 }, (_, i) => `lead-${i}@example.com`);

      const { sender, campaignId } = await schedule(agent, user.id, {
        recipients,
        // An hour from now, so that nothing about them changes during the test.
        startAt: new Date(Date.now() + 3_600_000).toISOString(),
        delaySeconds: 1,
      });
      await indexJobsDone();

      // One job did it: two pages of 500.
      const completed = await searchIndexQueue.getCompleted();
      expect(completed.map((job) => [job.name, job.id, job.returnvalue])).toEqual([
        [
          INDEX_CAMPAIGN_JOB,
          indexCampaignJobId(campaignId),
          { indexed: 1000, current: 0, missing: 0 },
        ],
      ]);

      // All of them, each once, and nothing else.
      expect(await search.count()).toBe(1000);
      expect(await db.email.count({ where: { campaignId } })).toBe(1000);
      const everyone = await search.client.search({
        index: search.alias,
        size: 0,
        aggs: { recipients: { cardinality: { field: 'recipient', precision_threshold: 2000 } } },
      });
      expect((everyone.aggregations?.recipients as { value: number }).value).toBe(1000);

      // One of them, in full.
      const row = await db.email.findFirstOrThrow({
        where: { campaignId, recipient: 'lead-417@example.com' },
      });
      expect(await search.document(user.id, row.id)).toEqual({
        id: row.id,
        userId: user.id,
        campaignId,
        senderId: sender.id,
        senderEmail: sender.email,
        senderName: sender.displayName,
        recipient: 'lead-417@example.com',
        subject: 'Meeting follow-up',
        bodyText: 'Hi, just following up.',
        status: 'scheduled',
        scheduledAt: row.scheduledAt.toISOString(),
        createdAt: row.createdAt.toISOString(),
        updatedAt: row.updatedAt.toISOString(),
      });
    }, 60_000);

    it('adds no second job when the same request is sent again', async () => {
      const { agent, user } = await loginAs(app);
      const body = {
        recipients: ['a@example.com', 'b@example.com'],
        startAt: new Date(Date.now() + 3_600_000).toISOString(),
      };

      const first = await schedule(agent, user.id, body, 'same-key-0001');
      const sender = await db.sender.findUniqueOrThrow({ where: { id: first.sender.id } });
      const again = await agent
        .post('/api/emails/schedule')
        .set('Idempotency-Key', 'same-key-0001')
        .send({
          senderId: sender.id,
          subject: 'Meeting follow-up',
          bodyHtml: '<p>Hi, just <b>following up</b>.</p>',
          delaySeconds: 0,
          hourlyLimit: 200,
          ...body,
        });

      expect(dataOf<ScheduleResult>(again)).toMatchObject({
        replayed: true,
        campaignId: first.campaignId,
      });
      const waiting = await searchIndexQueue.getJobs(['waiting']);
      expect(waiting.map((job) => job.id)).toEqual([indexCampaignJobId(first.campaignId)]);
    });

    it('answers the schedule request as usual when the index job cannot be added', async () => {
      const { agent, user } = await loginAs(withoutIndexQueue.app);

      const { campaignId } = await schedule(agent, user.id, { recipients: ['a@example.com'] });

      // Stored and queued for sending, exactly as if search did not exist.
      expect(await db.email.count({ where: { campaignId, enqueuedAt: { not: null } } })).toBe(1);
      expect(withoutIndexQueue.logs.byEvent('ELASTICSEARCH_INDEX_FAILED')).toMatchObject([
        { level: 'warn', reason: 'could_not_enqueue', campaignId },
      ]);
    });
  });

  describe('Task 11.4: status changes', () => {
    const startEmailWorker = (options: Partial<Parameters<typeof emailWorkers.start>[0]> = {}) => {
      const transport = recordingTransport();
      return emailWorkers
        .start({
          transport,
          concurrency: 1,
          searchIndex: createSearchIndexJobs({ queue: searchIndexQueue }),
          ...options,
        })
        .then(() => transport);
    };
    const allSettled = (campaignId: string, count: number) =>
      waitFor(
        async () =>
          (await db.email.count({ where: { campaignId, status: { in: ['SENT', 'FAILED'] } } })) ===
          count,
        { timeoutMs: 20_000, what: `${count} emails to be sent or failed` },
      );

    it('after a send, the document says sent, when, and with which Message-ID', async () => {
      const { agent, user } = await loginAs(app);
      await startIndexWorker();
      await startEmailWorker();

      const { campaignId } = await schedule(agent, user.id, {
        recipients: ['a@example.com', 'b@example.com', 'c@example.com'],
      });
      await allSettled(campaignId, 3);
      await indexJobsDone();

      const rows = await db.email.findMany({ where: { campaignId }, orderBy: { sequence: 'asc' } });
      const documents = await documentsOf(campaignId);
      expect(documents).toHaveLength(3);
      for (const row of rows) {
        expect(await search.document(user.id, row.id)).toMatchObject({
          status: 'sent',
          sentAt: row.sentAt?.toISOString(),
          messageId: row.messageId,
          updatedAt: row.updatedAt.toISOString(),
        });
      }
      // The index is at the row's own version: nothing later was missed.
      const stored = await search.client.get({
        index: search.alias,
        id: rows[0]?.id ?? '',
        routing: user.id,
      });
      expect(stored._version).toBe(rows[0]?.version);
    }, 40_000);

    it('after a failure, the document says failed, when, and why', async () => {
      const { agent, user } = await loginAs(app);
      await startIndexWorker();
      const transport = await startEmailWorker();
      transport.failNext(permanent('550 5.1.1 Mailbox does not exist'));

      const { campaignId } = await schedule(agent, user.id, { recipients: ['gone@example.com'] });
      await allSettled(campaignId, 1);
      await indexJobsDone();

      const row = await db.email.findFirstOrThrow({ where: { campaignId } });
      expect(await search.document(user.id, row.id)).toMatchObject({
        status: 'failed',
        failedAt: row.failedAt?.toISOString(),
        failureReason: row.failureReason,
      });
    }, 40_000);

    it('when the limiter moves an email, the document says until when; and then that it was sent', async () => {
      const { agent, user } = await loginAs(app);
      await startIndexWorker();
      await startEmailWorker({
        limiter: limiters.create({ windowMs: WINDOW_MS }),
        sendingLimits: config.sending,
      });
      await atStartOfNextWindow(redis, WINDOW_MS);

      const { campaignId } = await schedule(agent, user.id, {
        recipients: ['first@example.com', 'second@example.com'],
        hourlyLimit: 1,
      });
      const second = await db.email.findFirstOrThrow({
        where: { campaignId, recipient: 'second@example.com' },
      });

      // While it waits: still scheduled, and the index knows for when.
      await waitFor(
        async () => (await search.document(user.id, second.id))?.deferredUntil !== undefined,
        { timeoutMs: 10_000, what: 'the deferral to reach the index' },
      );
      const waiting = await db.email.findUniqueOrThrow({ where: { id: second.id } });
      expect(await search.document(user.id, second.id)).toMatchObject({
        status: 'scheduled',
        deferredUntil: waiting.deferredUntil?.toISOString(),
      });

      await allSettled(campaignId, 2);
      await indexJobsDone();
      expect(await search.document(user.id, second.id)).toMatchObject({ status: 'sent' });
    }, 40_000);

    it('ends with the right documents when every email was sent before the indexer ran at all', async () => {
      const { agent, user } = await loginAs(app);
      await startEmailWorker();

      const { campaignId } = await schedule(agent, user.id, {
        recipients: Array.from({ length: 12 }, (_, i) => `lead-${i}@example.com`),
      });
      await allSettled(campaignId, 12);
      // Thirteen jobs are waiting: the campaign's, and one per send. They are
      // now run four at a time, in whatever order.
      expect(await searchIndexQueue.getWaitingCount()).toBe(13);
      await startIndexWorker();
      await indexJobsDone();

      const documents = await documentsOf(campaignId);
      expect(documents).toHaveLength(12);
      expect(documents.map((document) => document.status)).toEqual(Array(12).fill('sent'));
      expect(await searchIndexQueue.getFailedCount()).toBe(0);
    }, 40_000);

    it('sends the email even when the index job cannot be added', async () => {
      const { agent, user } = await loginAs(app);
      const transport = await startEmailWorker({
        searchIndex: {
          campaignScheduled: () => Promise.resolve(),
          emailsChanged: () => Promise.reject(new Error('Redis is not answering')),
        },
      });

      const { campaignId } = await schedule(agent, user.id, { recipients: ['a@example.com'] });
      await allSettled(campaignId, 1);

      expect(transport.sends).toHaveLength(1);
      expect(await db.email.findFirstOrThrow({ where: { campaignId } })).toMatchObject({
        status: 'SENT',
        attemptCount: 1,
      });
      expect(logs.byEvent('ELASTICSEARCH_INDEX_FAILED')).toMatchObject([
        { level: 'warn', reason: 'could_not_enqueue' },
      ]);
    }, 40_000);
  });
});
