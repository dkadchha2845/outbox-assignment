import { Worker } from 'bullmq';
import request from 'supertest';
import { afterAll, describe, expect, it } from 'vitest';
import { createDatabase } from '../../../src/db/client.js';
import { newId } from '../../../src/lib/ids.js';
import { createSearchClient } from '../../../src/modules/search/client.js';
import { createEmailQueue } from '../../../src/queues/email-queue.js';
import { emailJobId, SEND_EMAIL_JOB } from '../../../src/queues/names.js';
import { createNotificationsQueue } from '../../../src/queues/notifications.js';
import { createSearchIndexQueue } from '../../../src/queues/search-index.js';
import { createQueueConnection } from '../../../src/redis/client.js';
import { useTestApp } from '../../helpers/app.js';
import { testConfig } from '../../helpers/config.js';
import { dataOf, errorOf } from '../../helpers/http.js';
import { useTestQueue, waitFor } from '../../helpers/queue.js';
import { unreachableRedis } from '../../helpers/redis.js';

const NO_JOBS = { waiting: 0, delayed: 0, active: 0, completed: 0, failed: 0 };

describe('GET /ready', () => {
  describe('with PostgreSQL and Redis reachable', () => {
    const { app, queues } = useTestApp();
    const { connect } = useTestQueue();

    it('returns 200 and lists each dependency as up', async () => {
      const response = await request(app).get('/ready');

      expect(response.status).toBe(200);
      expect(dataOf(response)).toEqual({
        status: 'ready',
        checks: { database: 'up', redis: 'up', elasticsearch: 'up' },
        queues: {
          'email-send': NO_JOBS,
          notifications: NO_JOBS,
          'search-index': NO_JOBS,
        },
      });
    });

    it('reports how many jobs each queue holds, in each state, as of now', async () => {
      const data = (id: string) => ({
        emailId: id,
        campaignId: newId(),
        senderId: newId(),
        userId: newId(),
        scheduledAt: new Date().toISOString(),
      });
      const before = dataOf<{ queues: Record<string, unknown> }>(await request(app).get('/ready'));
      const [a, b, c] = [newId(), newId(), newId()];
      await queues.email.add(SEND_EMAIL_JOB, data(a), { jobId: emailJobId(a), delay: 3_600_000 });
      await queues.email.add(SEND_EMAIL_JOB, data(b), { jobId: emailJobId(b), delay: 3_600_000 });
      await queues.email.add(SEND_EMAIL_JOB, data(c), { jobId: emailJobId(c) });
      await queues.searchIndex.add('index-emails', { emailIds: [a] });
      await queues.notifications.add('rate-limit-alert', {
        userId: newId(),
        senderId: newId(),
        emailId: a,
        windowStart: 0,
        windowEnd: 1,
        limit: 1,
      });

      const after = dataOf<{ queues: Record<string, unknown> }>(await request(app).get('/ready'));

      expect(before.queues['email-send']).toEqual(NO_JOBS);
      expect(after.queues).toEqual({
        'email-send': { ...NO_JOBS, delayed: 2, waiting: 1 },
        notifications: { ...NO_JOBS, waiting: 1 },
        'search-index': { ...NO_JOBS, waiting: 1 },
      });
    });

    it('counts finished jobs too: completed and failed', async () => {
      const worker = new Worker(
        queues.searchIndex.name,
        (job) =>
          job.data && 'campaignId' in job.data
            ? Promise.reject(new Error('refused'))
            : Promise.resolve({ indexed: 0, current: 0, missing: 0 }),
        { connection: connect('worker') },
      );
      await queues.searchIndex.add('index-emails', { emailIds: [] });
      await queues.searchIndex.add('index-campaign', { campaignId: newId() }, { attempts: 1 });
      await waitFor(
        async () =>
          (await queues.searchIndex.getCompletedCount()) === 1 &&
          (await queues.searchIndex.getFailedCount()) === 1,
        { timeoutMs: 10_000, what: 'one job to complete and one to fail' },
      );
      await worker.close();

      const ready = dataOf<{ queues: Record<string, unknown> }>(await request(app).get('/ready'));

      expect(ready.queues['search-index']).toEqual({ ...NO_JOBS, completed: 1, failed: 1 });
    });

    it('says nothing about the jobs themselves', async () => {
      const id = newId();
      await queues.email.add(
        SEND_EMAIL_JOB,
        { emailId: id, campaignId: newId(), senderId: newId(), userId: newId(), scheduledAt: '' },
        { jobId: emailJobId(id), delay: 3_600_000 },
      );

      const response = await request(app).get('/ready');

      expect(response.text).not.toContain(id);
    });
  });

  describe('with Elasticsearch unreachable', () => {
    const { app } = useTestApp({
      overrides: {
        searchClient: createSearchClient({
          ...testConfig().elasticsearch,
          // A port nothing listens on.
          url: 'http://127.0.0.1:9',
        }),
      },
    });

    it('is still ready, and says that Elasticsearch is down', async () => {
      const response = await request(app).get('/ready');

      expect(response.status).toBe(200);
      expect(dataOf(response)).toEqual({
        status: 'ready',
        checks: { database: 'up', redis: 'up', elasticsearch: 'down' },
        queues: expect.any(Object) as object,
      });
      expect(response.text).not.toMatch(/127\.0\.0\.1|ECONNREFUSED/);
    });
  });

  describe('with the queues unreachable but Redis answering', () => {
    // The queues have connections of their own. This is one that goes nowhere.
    const nowhere = createQueueConnection({
      url: 'redis://127.0.0.1:1/1',
      name: 'test-unreachable-queues',
      role: 'producer',
      onError: () => {},
    });
    const { app } = useTestApp({
      overrides: {
        queues: {
          email: createEmailQueue({ connection: nowhere, attempts: 1 }),
          notifications: createNotificationsQueue({ connection: nowhere }),
          searchIndex: createSearchIndexQueue({ connection: nowhere }),
        },
      },
    });
    afterAll(() => {
      nowhere.disconnect();
    });

    it('still answers, promptly, with no counts instead of wrong ones', async () => {
      const startedAt = Date.now();

      const response = await request(app).get('/ready');

      expect(response.status).toBe(200);
      expect(dataOf(response)).toMatchObject({ status: 'ready', queues: null });
      expect(Date.now() - startedAt).toBeLessThan(3500);
    });
  });

  describe('with Redis unreachable', () => {
    const { app } = useTestApp({ overrides: { redis: unreachableRedis() } });

    it('returns 503, names Redis, and leaks no connection detail', async () => {
      const response = await request(app).get('/ready');

      expect(response.status).toBe(503);
      expect(response.headers['retry-after']).toBe('5');
      expect(errorOf(response)).toMatchObject({
        code: 'SERVICE_UNAVAILABLE',
        details: [{ path: 'redis', message: 'down' }],
      });
      expect(response.text).not.toMatch(/127\.0\.0\.1|ECONNREFUSED|Stream/);
    });

    it('still answers the liveness probe', async () => {
      expect((await request(app).get('/health')).status).toBe(200);
    });
  });

  describe('with PostgreSQL unreachable', () => {
    const unreachableDb = createDatabase({
      url: 'postgresql://nobody:nothing@127.0.0.1:1/nowhere',
    });
    const { app } = useTestApp({ overrides: { db: unreachableDb } });

    it('returns 503 and names the database', async () => {
      const response = await request(app).get('/ready');

      expect(response.status).toBe(503);
      expect(errorOf(response).details).toEqual([{ path: 'database', message: 'down' }]);
      expect(response.text).not.toMatch(/127\.0\.0\.1|nobody|reach/);
    });
  });
});
