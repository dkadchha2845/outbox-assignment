import request from 'supertest';
import { describe, expect, it } from 'vitest';
import type { ScheduleResult } from '../../src/modules/campaigns/schedule.service.js';
import type { EmailListItem } from '../../src/modules/emails/email.service.js';
import { createSearchClient } from '../../src/modules/search/client.js';
import type { SearchResultItem } from '../../src/modules/search/search.service.js';
import { createSearchIndexJobs } from '../../src/queues/search-index.js';
import { useTestApp } from '../helpers/app.js';
import { loginAs } from '../helpers/auth.js';
import { testConfig } from '../helpers/config.js';
import { createSender } from '../helpers/factories.js';
import { dataOf, errorOf } from '../helpers/http.js';
import { waitFor } from '../helpers/queue.js';
import { useTestSearch } from '../helpers/search.js';
import { recordingTransport } from '../helpers/transport.js';
import { useTestSearchIndexWorkers, useTestWorkers } from '../helpers/worker.js';

/**
 * Task 11.6 — Elasticsearch goes away and comes back.
 *
 *   While it is away: scheduling succeeds, emails are sent, the lists work,
 *   search answers 503, and the API stays ready.
 *   When it is back: the index jobs that were waiting catch up, nothing is
 *   lost, and search answers again.
 *
 * The scenario is written once and run two ways: with the network to
 * Elasticsearch cut (in every test run), and with the container really stopped
 * (`npm run test:outage -w backend`).
 */
export interface Outage {
  /** The address the application under test uses for Elasticsearch. */
  url: string;
  /** Takes Elasticsearch away. */
  cut: () => Promise<void>;
  /** Brings it back, and returns once it answers. */
  restore: () => Promise<void>;
}

export function describeSearchOutage(
  name: string,
  outage: Outage,
  timing: {
    /** How long to wait for index jobs to catch up after the outage ends. */
    catchUpMs: number;
    testMs: number;
  },
): void {
  describe(name, () => {
    const viaOutage = createSearchClient(
      { ...testConfig().elasticsearch, url: outage.url },
      { requestTimeoutMs: 2000 },
    );
    const { app, db, searchIndexQueue, logs } = useTestApp({
      configure: () => testConfig({ MIN_SEND_DELAY_MS: '0' }),
      overrides: { searchClient: viaOutage },
      // 100 ms, 200 ms, 400 ms, ... : patient enough to outlast the outage.
      searchIndexQueue: { attempts: 14, backoffMs: 100 },
    });
    // The tests' own view of Elasticsearch, which does not go through the outage.
    const search = useTestSearch();
    const emailWorkers = useTestWorkers({ db, logger: logs.logger });
    const indexWorkers = useTestSearchIndexWorkers({ db, logger: logs.logger });

    it(
      'scheduling and sending carry on, search says 503, and the index catches up afterwards',
      async () => {
        const { agent, user } = await loginAs(app);
        const sender = await createSender(db, { userId: user.id });
        const transport = recordingTransport();
        await emailWorkers.start({
          transport,
          searchIndex: createSearchIndexJobs({ queue: searchIndexQueue }),
        });
        await indexWorkers.start({ client: viaOutage, alias: search.alias });
        const searchFor = (q: string) => agent.get('/api/search/emails').query({ q });

        // Before: search works.
        expect((await searchFor('lead')).status).toBe(200);

        // ── Elasticsearch goes away ──────────────────────────────────────────────────
        await outage.cut();
        try {
          // Scheduling succeeds.
          const scheduled = await agent.post('/api/emails/schedule').send({
            senderId: sender.id,
            subject: 'Meeting follow-up',
            bodyHtml: '<p>Hi, just following up.</p>',
            recipients: Array.from({ length: 5 }, (_, i) => `lead-${i}@example.com`),
            delaySeconds: 0,
            hourlyLimit: 200,
          });
          expect(scheduled.status).toBe(201);
          const { campaignId } = dataOf<ScheduleResult>(scheduled);

          // Sending succeeds: all five, once each, first try.
          await waitFor(
            async () => (await db.email.count({ where: { campaignId, status: 'SENT' } })) === 5,
            { timeoutMs: 20_000, what: 'five emails to be sent' },
          );
          expect(transport.sends).toHaveLength(5);
          expect(await db.email.count({ where: { campaignId, attemptCount: 1 } })).toBe(5);

          // The lists, which come from PostgreSQL, work.
          const sent = await agent.get('/api/emails/sent');
          expect(sent.status).toBe(200);
          expect(dataOf<EmailListItem[]>(sent)).toHaveLength(5);

          // Search says it is unavailable, and says so quickly.
          const startedAt = Date.now();
          const unavailable = await searchFor('lead');
          expect(unavailable.status).toBe(503);
          expect(errorOf(unavailable).code).toBe('SEARCH_UNAVAILABLE');
          expect(Date.now() - startedAt).toBeLessThan(4000);

          // The API is still ready, and reports what is down.
          const ready = await request(app).get('/ready');
          expect(ready.status).toBe(200);
          expect(dataOf(ready)).toMatchObject({
            checks: { database: 'up', redis: 'up', elasticsearch: 'down' },
          });

          // The index jobs are failing and being retried, not lost: six of
          // them, one for the campaign and one for each send.
          await waitFor(() => logs.byEvent('ELASTICSEARCH_INDEX_FAILED').length >= 6, {
            timeoutMs: 15_000,
            what: 'each index job to have failed at least once',
          });
          expect(logs.byEvent('ELASTICSEARCH_INDEX_FAILED')[0]).toMatchObject({
            level: 'warn',
            kind: 'unavailable',
            willRetry: true,
          });
          expect(await searchIndexQueue.getCompletedCount()).toBe(0);
          expect(await searchIndexQueue.getFailedCount()).toBe(0);
        } finally {
          // ── Elasticsearch comes back ───────────────────────────────────────────────
          await outage.restore();
        }

        // The jobs that were waiting run, with nothing done to make them.
        await waitFor(async () => (await searchIndexQueue.getCompletedCount()) === 6, {
          timeoutMs: timing.catchUpMs,
          intervalMs: 200,
          what: 'the six index jobs to complete',
        });
        expect(await searchIndexQueue.getFailedCount()).toBe(0);

        // Nothing was lost: five documents, each saying sent.
        await search.refresh();
        const found = await searchFor('lead');
        expect(found.status).toBe(200);
        const items = dataOf<SearchResultItem[]>(found);
        expect(items.map((item) => item.recipient).sort()).toEqual(
          Array.from({ length: 5 }, (_, i) => `lead-${i}@example.com`),
        );
        expect(items.map((item) => item.status)).toEqual(Array(5).fill('sent'));

        expect(dataOf(await request(app).get('/ready'))).toMatchObject({
          checks: { elasticsearch: 'up' },
        });
      },
      timing.testMs,
    );
  });
}
