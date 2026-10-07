import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Redis } from 'ioredis';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { ScheduleResult } from '../../src/modules/campaigns/schedule.service.js';
import { EMAIL_QUEUE } from '../../src/queues/names.js';
import { TEST_LOGIN_SECRET, testEnv } from '../helpers/config.js';
import { useTestDatabase } from '../helpers/db.js';
import { createSender } from '../helpers/factories.js';
import { dataOf } from '../helpers/http.js';
import { dockerOutageTestsEnabled } from '../helpers/live.js';
import { freePort, isRunning, loggedEvents, useProcesses } from '../helpers/process.js';
import { waitFor } from '../helpers/queue.js';

/**
 * Redis restarted under a running API and worker, with emails waiting.
 *
 * The schedule lives in Redis as a sorted set of delayed jobs, and Redis
 * writes it to disk (append-only file, fsync every second; see
 * docker/redis/redis.conf). So a restart of Redis should lose nothing, and
 * the two processes, which are not restarted, should reconnect and carry on.
 *
 * This starts a Redis of its own, with the same image and the same
 * persistence settings as the Compose service, so that nothing else on the
 * machine loses its Redis while the test runs. Off unless asked for:
 *
 *   npm run test:outage -w backend
 */
const run = promisify(execFile);
const docker = (...args: string[]) => run('docker', args, { timeout: 60_000 });
const NAME = `reachinbox-test-redis-${process.pid}`;
const IMAGE = 'redis:7.4-alpine';
const DELAYED = `bull:${EMAIL_QUEUE}:delayed`;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

if (!dockerOutageTestsEnabled()) {
  describe.skip('Redis restarted while emails are waiting (container)', () => {});
} else {
  describe('Redis restarted while emails are waiting (container)', () => {
    const db = useTestDatabase();
    const processes = useProcesses();
    let port = 0;
    let redis: Redis;

    const answering = () =>
      waitFor(
        () =>
          redis.ping().then(
            (pong) => pong === 'PONG',
            () => false,
          ),
        {
          timeoutMs: 30_000,
          intervalMs: 100,
          what: 'the Redis container to answer',
        },
      );

    beforeAll(async () => {
      port = await freePort();
      await docker(
        ...['run', '-d', '--name', NAME, '-p', `127.0.0.1:${port}:6379`, IMAGE],
        ...['redis-server', '--appendonly', 'yes', '--appendfsync', 'everysec'],
      );
      redis = new Redis({ host: '127.0.0.1', port, lazyConnect: false, maxRetriesPerRequest: 1 });
      redis.on('error', () => {});
      await answering();
    }, 120_000);

    beforeEach(async () => {
      await redis.flushall();
    });

    afterAll(async () => {
      redis?.disconnect();
      await docker('rm', '-f', NAME).catch(() => {});
    }, 60_000);

    /** The API and a worker on the container's Redis, and a campaign due in a few seconds. */
    const running = async (startInMs: number) => {
      const apiPort = await freePort();
      const env = testEnv({
        PORT: String(apiPort),
        REDIS_URL: `redis://127.0.0.1:${port}/0`,
        LOG_LEVEL: 'info',
        MAIL_TRANSPORT: 'stream',
        MIN_SEND_DELAY_MS: '0',
      });
      const api = processes.start('src/server.ts', env);
      const worker = processes.start('src/worker.ts', env);
      await Promise.all([
        api.waitForOutput('API_STARTED', 30_000),
        worker.waitForOutput('WORKER_STARTED', 30_000),
      ]);
      const agent = request.agent(`http://127.0.0.1:${apiPort}`);
      const login = await agent
        .post('/auth/test-login')
        .send({ secret: TEST_LOGIN_SECRET, email: 'redis.restart@example.com' });
      const sender = await createSender(db, { userId: dataOf<{ id: string }>(login).id });
      const schedule = (recipients: string[], inMs: number) =>
        agent.post('/api/emails/schedule').send({
          senderId: sender.id,
          subject: 'Meeting follow-up',
          bodyHtml: '<p>Hi, just following up.</p>',
          recipients,
          startAt: new Date(Date.now() + inMs).toISOString(),
          delaySeconds: 0,
          hourlyLimit: 200,
        });
      const response = await schedule(
        ['ada@example.com', 'grace@example.com', 'alan@example.com'],
        startInMs,
      );
      expect(response.status).toBe(201);
      const { campaignId } = dataOf<ScheduleResult>(response);
      const emails = await db.email.findMany({
        where: { campaignId },
        orderBy: { sequence: 'asc' },
      });
      return { api, worker, agent, emails, campaignId, schedule };
    };

    const expectSentOnceOnTime = async (
      started: Awaited<ReturnType<typeof running>>,
    ): Promise<void> => {
      const { api, worker, agent, emails, campaignId, schedule } = started;
      const rows = await waitFor(
        async () => {
          const all = await db.email.findMany({
            where: { campaignId },
            orderBy: { sequence: 'asc' },
          });
          if (all.some((row) => row.status === 'FAILED')) {
            throw new Error(`An email failed: ${all.map((row) => row.failureReason).join('; ')}`);
          }
          return all.every((row) => row.status === 'SENT') ? all : null;
        },
        { timeoutMs: 45_000, intervalMs: 100, what: 'all three to be sent' },
      );

      // The same two processes throughout: nothing was restarted but Redis.
      expect(isRunning(api)).toBe(true);
      expect(isRunning(worker)).toBe(true);
      expect(loggedEvents(api, 'API_STARTED')).toHaveLength(1);
      expect(loggedEvents(worker, 'WORKER_STARTED')).toHaveLength(1);

      // Once each, and not before their time.
      for (const row of rows) {
        expect(row.attemptCount).toBe(1);
        expect(row.sentAt?.getTime()).toBeGreaterThanOrEqual(row.scheduledAt.getTime());
      }
      await sleep(1000);
      const sent = loggedEvents(worker, 'EMAIL_SENT').map((line) => line.emailId);
      expect(sent).toHaveLength(3);
      expect(new Set(sent)).toEqual(new Set(emails.map((email) => email.id)));
      expect(await redis.zcard(DELAYED)).toBe(0);

      // The session was in Redis too, and the API can use Redis again.
      expect((await agent.get('/api/auth/me')).status).toBe(200);
      expect((await schedule(['later@example.com'], 3_600_000)).status).toBe(201);
      expect(await redis.zcard(DELAYED)).toBe(1);
    };

    it('a clean restart loses nothing: the processes reconnect and every email is sent once, on time', async () => {
      const started = await running(12_000);
      expect(await redis.zcard(DELAYED)).toBe(3);

      await docker('restart', '-t', '10', NAME);
      await answering();

      // The schedule came back from disk, and it is still ahead of us.
      expect(await redis.zcard(DELAYED)).toBe(3);
      expect(Date.now()).toBeLessThan(started.emails[0]?.scheduledAt.getTime() ?? 0);
      await expectSentOnceOnTime(started);
    }, 120_000);

    it('a hard kill, more than a second after scheduling, loses nothing either', async () => {
      const started = await running(14_000);
      // The append-only file is flushed every second. Give it two.
      await sleep(2500);

      await docker('kill', NAME);
      await docker('start', NAME);
      await answering();

      expect(await redis.zcard(DELAYED)).toBe(3);
      expect(Date.now()).toBeLessThan(started.emails[0]?.scheduledAt.getTime() ?? 0);
      await expectSentOnceOnTime(started);
    }, 120_000);

    it('emails that came due while Redis was down are sent once it is back, once each', async () => {
      const started = await running(4000);

      await docker('stop', '-t', '10', NAME);
      // Down across the scheduled time.
      await sleep(Math.max(0, (started.emails[0]?.scheduledAt.getTime() ?? 0) - Date.now()) + 1500);
      expect(await db.email.count({ where: { status: 'SENT' } })).toBe(0);
      await docker('start', NAME);
      await answering();

      await expectSentOnceOnTime(started);
    }, 120_000);
  });
}
