import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { beforeAll, describe, expect, it } from 'vitest';
import type { ScheduleResult } from '../../src/modules/campaigns/schedule.service.js';
import { TEST_LOGIN_SECRET, testEnv } from '../helpers/config.js';
import { useTestDatabase } from '../helpers/db.js';
import { createSender } from '../helpers/factories.js';
import { dataOf } from '../helpers/http.js';
import { buildBackend, freePort, kill, loggedEvents, useProcesses } from '../helpers/process.js';
import { useTestQueue, waitFor } from '../helpers/queue.js';
import { useTestRedis } from '../helpers/redis.js';

/**
 * AT-3 again, from the compiled output.
 *
 * Every other process-level test runs the TypeScript sources through a
 * loader. That is the same code, but it is not the same artifact: production
 * runs `node dist/server.js` and `node dist/worker.js`, and a build can be
 * wrong in ways the sources cannot be. An import that only a loader resolves,
 * or a file that is not TypeScript and so is not emitted (the limiter's Lua
 * script is read from disk beside the compiled module), would pass every
 * other test and fail on the first deploy.
 *
 * So: build, start what was built, schedule, kill both with SIGKILL, start
 * them again, and expect the email once, at its time.
 */
const dist = (file: string): string =>
  fileURLToPath(new URL(`../../dist/${file}`, import.meta.url));

describe('AT-3 from the compiled output', () => {
  const db = useTestDatabase();
  useTestRedis();
  const { queue } = useTestQueue();
  const processes = useProcesses();

  beforeAll(async () => {
    await buildBackend();
  }, 120_000);

  const backend = async (extra: Record<string, string> = {}) => {
    const port = await freePort();
    const env = testEnv({
      PORT: String(port),
      LOG_LEVEL: 'info',
      MAIL_TRANSPORT: 'stream',
      MIN_SEND_DELAY_MS: '0',
      ...extra,
    });
    return {
      startApi: async () => {
        const api = processes.start('dist/server.js', env);
        await api.waitForOutput('API_STARTED', 30_000);
        return api;
      },
      startWorker: async () => {
        const worker = processes.start('dist/worker.js', env);
        await worker.waitForOutput('WORKER_STARTED', 30_000);
        return worker;
      },
      agent: request.agent(`http://127.0.0.1:${port}`),
    };
  };

  const schedule = async (
    agent: ReturnType<typeof request.agent>,
    options: { recipients: string[]; startInMs: number; hourlyLimit?: number },
  ) => {
    const login = await agent
      .post('/auth/test-login')
      .send({ secret: TEST_LOGIN_SECRET, email: 'compiled.check@example.com' });
    expect(login.status).toBe(200);
    const sender = await createSender(db, { userId: dataOf<{ id: string }>(login).id });
    const response = await agent.post('/api/emails/schedule').send({
      senderId: sender.id,
      subject: 'Meeting follow-up',
      bodyHtml: '<p>Hi, just following up.</p>',
      recipients: options.recipients,
      startAt: new Date(Date.now() + options.startInMs).toISOString(),
      delaySeconds: 0,
      hourlyLimit: options.hourlyLimit ?? 200,
    });
    expect(response.status).toBe(201);
    const { campaignId } = dataOf<ScheduleResult>(response);
    return db.email.findMany({ where: { campaignId }, orderBy: { sequence: 'asc' } });
  };

  it('builds everything the two processes load, the limiter script included', () => {
    for (const file of ['server.js', 'worker.js', 'modules/rate-limit/acquire.lua']) {
      expect(existsSync(dist(file)), file).toBe(true);
    }
  });

  it('runs as Node alone: no loader, and the processes are the files in dist', async () => {
    const { startApi, startWorker } = await backend();
    const [api, worker] = await Promise.all([startApi(), startWorker()]);

    expect(api.child.spawnargs.slice(1)).toEqual(['dist/server.js']);
    expect(worker.child.spawnargs.slice(1)).toEqual(['dist/worker.js']);
    expect(loggedEvents(api, 'API_STARTED')).toHaveLength(1);
    expect(loggedEvents(worker, 'WORKER_STARTED')).toHaveLength(1);
  }, 60_000);

  it('sends the email once, at its scheduled time, after both were killed and restarted', async () => {
    const { startApi, startWorker, agent } = await backend();
    const api = await startApi();
    const worker = await startWorker();

    const [email] = await schedule(agent, { recipients: ['ada@example.com'], startInMs: 6000 });
    if (!email) throw new Error('no email was scheduled');
    expect(await queue.getJobState(email.bullJobId)).toBe('delayed');

    expect(await Promise.all([kill(api), kill(worker)])).toEqual(['SIGKILL', 'SIGKILL']);
    expect(await queue.getJobState(email.bullJobId)).toBe('delayed');

    const api2 = await startApi();
    const worker2 = await startWorker();
    expect(Date.now()).toBeLessThan(email.scheduledAt.getTime());
    expect(loggedEvents(api2, 'QUEUE_REPAIRED')).toEqual([]);

    const sent = await waitFor(
      async () => {
        const row = await db.email.findUniqueOrThrow({ where: { id: email.id } });
        if (row.status === 'FAILED') throw new Error(`The email failed: ${row.failureReason}`);
        return row.status === 'SENT' ? row : null;
      },
      { timeoutMs: 20_000, intervalMs: 50, what: 'the email to be sent' },
    );
    const lateBy = (sent.sentAt?.getTime() ?? 0) - email.scheduledAt.getTime();
    expect(lateBy).toBeGreaterThanOrEqual(0);
    expect(lateBy).toBeLessThan(1500);
    expect(sent.attemptCount).toBe(1);

    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(loggedEvents(worker, 'EMAIL_JOB_STARTED')).toEqual([]);
    expect(loggedEvents(worker2, 'EMAIL_SENT')).toMatchObject([{ emailId: email.id }]);
  }, 60_000);

  it('holds the limit per window with the script it was built with', async () => {
    // Three emails due at once, two allowed in a window of two seconds: the
    // compiled worker has to read acquire.lua from dist and run it.
    const { startApi, startWorker, agent } = await backend({ RATE_LIMIT_WINDOW_MS: '2000' });
    await startApi();
    const worker = await startWorker();

    const emails = await schedule(agent, {
      recipients: ['ada@example.com', 'grace@example.com', 'alan@example.com'],
      startInMs: 0,
      hourlyLimit: 2,
    });

    await waitFor(async () => (await db.email.count({ where: { status: 'SENT' } })) === 3, {
      timeoutMs: 20_000,
      intervalMs: 50,
      what: 'all three to be sent',
    });
    const releases = loggedEvents(worker, 'EMAIL_SEND_RELEASED') as unknown as {
      emailId: string;
      windowStart: number;
    }[];
    expect(new Set(releases.map((release) => release.emailId))).toEqual(
      new Set(emails.map((email) => email.id)),
    );
    const perWindow = new Map<number, number>();
    for (const release of releases) {
      perWindow.set(release.windowStart, (perWindow.get(release.windowStart) ?? 0) + 1);
    }
    expect([...perWindow.values()].every((count) => count <= 2)).toBe(true);
    expect(perWindow.size).toBeGreaterThanOrEqual(2);
  }, 60_000);
});
