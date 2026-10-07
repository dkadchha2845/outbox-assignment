import request from 'supertest';
import type TestAgent from 'supertest/lib/agent.js';
import { describe, expect, it } from 'vitest';
import type { ScheduleResult } from '../../src/modules/campaigns/schedule.service.js';
import { emailJobId } from '../../src/queues/names.js';
import { TEST_LOGIN_SECRET, testConfig, testEnv } from '../helpers/config.js';
import { useTestDatabase } from '../helpers/db.js';
import { dataOf } from '../helpers/http.js';
import {
  freePort,
  kill,
  loggedEvents,
  useProcesses,
  type RunningProcess,
} from '../helpers/process.js';
import { useTestQueue, waitFor } from '../helpers/queue.js';
import { useTestRedis } from '../helpers/redis.js';
import { createLocalSmtpSender } from '../helpers/smtp-sender.js';
import { useSmtpServer } from '../helpers/smtp-server.js';

/**
 * AT-3 — Restart persistence.
 *
 *   Schedule a future email. Kill the API and the worker. Restart them before
 *   the scheduled time.
 *   Expected: the email is sent once, at its scheduled time.
 *
 * The API and the worker here are the real entry points, `src/server.ts` and
 * `src/worker.ts`, each its own operating-system process, configured as in
 * production (SMTP, TLS required). They are stopped with SIGKILL, which gives
 * a process no chance to save anything: whatever survives was already outside
 * it. What survives is the schedule, because it never lived in a process. It
 * is a sorted set in Redis and rows in PostgreSQL.
 *
 * Sends are counted at the mail server: a local SMTP server speaking TLS,
 * which the worker process is told to trust through NODE_EXTRA_CA_CERTS.
 */

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('AT-3: the schedule survives the API and the worker being killed', () => {
  const db = useTestDatabase();
  useTestRedis();
  const { queue } = useTestQueue();
  const server = useSmtpServer({ tls: true });
  const processes = useProcesses();
  const config = testConfig();

  const backend = async (): Promise<{
    env: Record<string, string>;
    startApi: () => Promise<RunningProcess>;
    startWorker: () => Promise<RunningProcess>;
    agent: TestAgent;
  }> => {
    const port = await freePort();
    const env = testEnv({
      PORT: String(port),
      LOG_LEVEL: 'info',
      MAIL_TRANSPORT: 'smtp',
      MIN_SEND_DELAY_MS: '0',
      NODE_EXTRA_CA_CERTS: server().caFile ?? '',
    });
    return {
      env,
      startApi: async () => {
        const api = processes.start('src/server.ts', env);
        await api.waitForOutput('API_STARTED');
        return api;
      },
      startWorker: async () => {
        const worker = processes.start('src/worker.ts', env);
        await worker.waitForOutput('WORKER_STARTED');
        return worker;
      },
      agent: request.agent(`http://127.0.0.1:${port}`),
    };
  };

  /** Logs in over HTTP and schedules a campaign from a sender on the local mail server. */
  const schedule = async (
    agent: TestAgent,
    options: { recipients: string[]; startInMs: number; delaySeconds?: number },
  ) => {
    const login = await agent
      .post('/auth/test-login')
      .send({ secret: TEST_LOGIN_SECRET, email: 'restart.check@example.com' });
    const sender = await createLocalSmtpSender(db, config, server(), {
      userId: dataOf<{ id: string }>(login).id,
    });
    const response = await agent.post('/api/emails/schedule').send({
      senderId: sender.id,
      subject: 'Meeting follow-up',
      bodyHtml: '<p>Hi, just following up.</p>',
      recipients: options.recipients,
      startAt: new Date(Date.now() + options.startInMs).toISOString(),
      delaySeconds: options.delaySeconds ?? 0,
      hourlyLimit: 200,
    });
    expect(response.status).toBe(201);
    const { campaignId } = dataOf<ScheduleResult>(response);
    return db.email.findMany({ where: { campaignId }, orderBy: { sequence: 'asc' } });
  };

  /** Each job's ID, when it was created, and when it is due, as Redis has them. */
  const jobsInRedis = async () => {
    const jobs = await queue.getJobs(['delayed', 'waiting', 'active', 'prioritized']);
    return jobs
      .map((job) => ({
        id: job.id,
        createdAt: job.timestamp,
        dueAt: job.timestamp + (job.opts.delay ?? 0),
      }))
      .sort((a, b) => String(a.id).localeCompare(String(b.id)));
  };

  const allSent = (count: number, timeoutMs = 20_000) =>
    waitFor(
      async () => {
        const rows = await db.email.findMany({ orderBy: { sequence: 'asc' } });
        if (rows.some((row) => row.status === 'FAILED')) {
          throw new Error(`An email failed: ${rows.map((row) => row.failureReason).join('; ')}`);
        }
        return rows.filter((row) => row.status === 'SENT').length === count ? rows : null;
      },
      { timeoutMs, intervalMs: 50, what: `${count} emails to be sent` },
    );

  const acceptedPerRecipient = () => {
    const counts: Record<string, number> = {};
    for (const message of server().accepted) {
      for (const recipient of message.to) counts[recipient] = (counts[recipient] ?? 0) + 1;
    }
    return counts;
  };

  it('sends the email once, at its scheduled time, after both processes were killed and restarted', async () => {
    const { startApi, startWorker, agent } = await backend();
    const api = await startApi();
    const worker = await startWorker();

    const [email] = await schedule(agent, { recipients: ['ada@example.com'], startInMs: 6000 });
    if (!email) throw new Error('no email was scheduled');
    const before = await jobsInRedis();
    expect(before).toEqual([
      {
        id: emailJobId(email.id),
        createdAt: expect.any(Number) as number,
        dueAt: expect.any(Number) as number,
      },
    ]);
    expect(Math.abs((before[0]?.dueAt ?? 0) - email.scheduledAt.getTime())).toBeLessThan(50);

    // ── Kill both. No shutdown handler runs. ──────────────────────────────────────
    expect(await Promise.all([kill(api), kill(worker)])).toEqual(['SIGKILL', 'SIGKILL']);
    expect(api.output()).not.toContain('SHUTDOWN_STARTED');
    expect(worker.output()).not.toContain('SHUTDOWN_STARTED');

    // Nothing is running. The schedule is still there, untouched.
    expect(await jobsInRedis()).toEqual(before);
    expect(await db.email.findUniqueOrThrow({ where: { id: email.id } })).toEqual(email);
    expect(server().sessions).toHaveLength(0);

    // ── Restart both, before the scheduled time ───────────────────────────────────
    const api2 = await startApi();
    const worker2 = await startWorker();
    expect(Date.now()).toBeLessThan(email.scheduledAt.getTime());

    // Starting up re-created nothing: the same job, created when it was first
    // created, due when it was first due.
    expect(await jobsInRedis()).toEqual(before);
    expect(loggedEvents(api2, 'QUEUE_REPAIRED')).toEqual([]);
    expect((await db.email.findUniqueOrThrow({ where: { id: email.id } })).status).toBe(
      'SCHEDULED',
    );

    // ── It is sent once, at its time ────────────────────────────────────────────────
    const [sent] = await allSent(1);
    const lateBy = (sent?.sentAt?.getTime() ?? 0) - email.scheduledAt.getTime();
    expect(lateBy).toBeGreaterThanOrEqual(0);
    expect(lateBy).toBeLessThan(1500);
    expect(sent).toMatchObject({ attemptCount: 1, messageId: `<${email.id}@test.local>` });

    await sleep(500);
    expect(acceptedPerRecipient()).toEqual({ 'ada@example.com': 1 });
    expect(server().sessions).toHaveLength(1);
    // Sent by the second worker; the first never touched it.
    expect(loggedEvents(worker, 'EMAIL_JOB_STARTED')).toEqual([]);
    expect(loggedEvents(worker2, 'EMAIL_SENT')).toMatchObject([{ emailId: email.id }]);
  }, 40_000);

  it('sends once, late, when the scheduled time passed while everything was down', async () => {
    const { startApi, startWorker, agent } = await backend();
    const api = await startApi();
    const worker = await startWorker();
    const [email] = await schedule(agent, { recipients: ['ada@example.com'], startInMs: 2500 });
    if (!email) throw new Error('no email was scheduled');

    await Promise.all([kill(api), kill(worker)]);

    // The time comes and goes with nothing running.
    await sleep(email.scheduledAt.getTime() - Date.now() + 2000);
    expect((await db.email.findUniqueOrThrow({ where: { id: email.id } })).status).toBe(
      'SCHEDULED',
    );
    expect(server().sessions).toHaveLength(0);
    expect(await queue.getJobState(emailJobId(email.id))).toBe('delayed');

    // Only the worker comes back. Sending does not need the API.
    const worker2 = await startWorker();
    const [sent] = await allSent(1);

    expect((sent?.sentAt?.getTime() ?? 0) - email.scheduledAt.getTime()).toBeGreaterThan(2000);
    expect(sent?.attemptCount).toBe(1);
    await sleep(500);
    expect(acceptedPerRecipient()).toEqual({ 'ada@example.com': 1 });
    expect(loggedEvents(worker2, 'EMAIL_SENT')).toHaveLength(1);

    // And when the API returns it finds nothing to repair and re-sends nothing.
    const api2 = await startApi();
    await sleep(500);
    expect(loggedEvents(api2, 'QUEUE_REPAIRED')).toEqual([]);
    expect(server().sessions).toHaveLength(1);
  }, 40_000);

  it('survives being killed and restarted several times before the scheduled time', async () => {
    const { startApi, startWorker, agent } = await backend();
    let api = await startApi();
    let worker = await startWorker();
    const [email] = await schedule(agent, { recipients: ['ada@example.com'], startInMs: 9000 });
    if (!email) throw new Error('no email was scheduled');
    const before = await jobsInRedis();

    for (let round = 0; round < 3; round += 1) {
      await Promise.all([kill(api), kill(worker)]);
      api = await startApi();
      worker = await startWorker();
      expect(await jobsInRedis()).toEqual(before);
    }
    expect(Date.now()).toBeLessThan(email.scheduledAt.getTime());

    const [sent] = await allSent(1);

    expect((sent?.sentAt?.getTime() ?? 0) - email.scheduledAt.getTime()).toBeLessThan(1500);
    await sleep(500);
    expect(acceptedPerRecipient()).toEqual({ 'ada@example.com': 1 });
  }, 60_000);

  it('sends every email of a campaign once, none early, when killed and restarted before it starts', async () => {
    const recipients = Array.from({ length: 20 }, (_, i) => `lead-${i}@example.com`);
    const { startApi, startWorker, agent } = await backend();
    const api = await startApi();
    const worker = await startWorker();
    const emails = await schedule(agent, { recipients, startInMs: 6000, delaySeconds: 0.1 });
    expect(emails).toHaveLength(20);
    const before = await jobsInRedis();
    expect(before).toHaveLength(20);

    await Promise.all([kill(api), kill(worker)]);
    const api2 = await startApi();
    await startWorker();
    await startWorker();
    expect(await jobsInRedis()).toEqual(before);
    expect(loggedEvents(api2, 'QUEUE_REPAIRED')).toEqual([]);

    const sent = await allSent(20);
    await sleep(500);

    expect(acceptedPerRecipient()).toEqual(
      Object.fromEntries(recipients.map((recipient) => [recipient, 1])),
    );
    expect(server().bodiesReceived()).toBe(20);
    for (const row of sent) {
      expect(row.attemptCount).toBe(1);
      expect(row.sentAt?.getTime()).toBeGreaterThanOrEqual(row.scheduledAt.getTime());
    }
  }, 60_000);
});
