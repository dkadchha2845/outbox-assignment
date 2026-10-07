import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import type { ScheduleResult } from '../../src/modules/campaigns/schedule.service.js';
import { createEmailRepository } from '../../src/modules/emails/email.repository.js';
import { createEmailEnqueuer } from '../../src/queues/enqueue.js';
import { emailJobId, SEND_EMAIL_JOB } from '../../src/queues/names.js';
import { useTestApp } from '../helpers/app.js';
import { loginAs } from '../helpers/auth.js';
import { testConfig } from '../helpers/config.js';
import { dataOf } from '../helpers/http.js';
import { waitFor } from '../helpers/queue.js';
import { createLocalSmtpSender, localSmtpTransport } from '../helpers/smtp-sender.js';
import { useSmtpServer } from '../helpers/smtp-server.js';
import { useTestWorkers } from '../helpers/worker.js';

/**
 * AT-4 — Idempotency.
 *
 *   Submit the same request twice with one Idempotency-Key; add the same job
 *   twice.
 *   Expected: one campaign, one job per email, one send per email.
 *
 * Four layers each stop a different way of sending an email twice (see
 * docs/QUEUE_DESIGN.md, section 9). Each has its own tests. This one attacks
 * all four on the same campaign and counts at the only place that finally
 * matters: the mail server. It is a local SMTP server, so "how many times did
 * this recipient's message arrive" is a fact, not something a test double
 * reports about itself.
 */

const RECIPIENTS = [
  'ada@example.com',
  'grace@example.com',
  'alan@example.com',
  'edsger@example.com',
  'barbara@example.com',
  'donald@example.com',
];

describe('AT-4: idempotency across the API, the database, the queue, and the worker', () => {
  const { app, db, queue, config, logs } = useTestApp({
    // No gap between emails, so every job is due at the same instant and
    // everything that can race does.
    configure: () => testConfig({ MIN_SEND_DELAY_MS: '0' }),
    // A 40 ms backoff, so a retried attempt happens within the test.
    queue: { attempts: 4, backoffMs: 40 },
  });
  const workers = useTestWorkers({ db, logger: logs.logger });
  const server = useSmtpServer();
  const enqueuer = createEmailEnqueuer({ queue, emails: createEmailRepository(db) });

  const startWorkers = async (count: number) => {
    for (let i = 0; i < count; i += 1) {
      await workers.start({
        transport: localSmtpTransport(config),
        concurrency: 5,
        // A duplicate job that finds its email mid-send waits until the claim
        // is this old before looking again (over a minute in production).
        claimStaleAfterMs: 400,
      });
    }
  };

  const queueIsIdle = () =>
    waitFor(
      async () => {
        const counts = await queue.getJobCounts('waiting', 'active', 'delayed', 'prioritized');
        return Object.values(counts).reduce((sum, n) => sum + n, 0) === 0;
      },
      { timeoutMs: 15_000, what: 'every job to finish' },
    );

  /** What the mail server holds for each recipient. */
  const acceptedPerRecipient = () => {
    const counts: Record<string, number> = {};
    for (const message of server().accepted) {
      for (const recipient of message.to) counts[recipient] = (counts[recipient] ?? 0) + 1;
    }
    return counts;
  };
  const once = Object.fromEntries(RECIPIENTS.map((recipient) => [recipient, 1]));

  it('sends each email once, whatever is repeated', async () => {
    const { agent, user } = await loginAs(app);
    const sender = await createLocalSmtpSender(db, config, server(), { userId: user.id });
    const key = randomUUID();
    const body = {
      senderId: sender.id,
      subject: 'Meeting follow-up',
      bodyHtml: '<p>Hi, just following up.</p>',
      recipients: RECIPIENTS,
      // Far enough ahead that all the repeating below happens before anything is due.
      startAt: new Date(Date.now() + 2500).toISOString(),
      delaySeconds: 0,
      hourlyLimit: 200,
    };
    const post = () => agent.post('/api/emails/schedule').set('Idempotency-Key', key).send(body);

    // ── Layer 1, the API: the same request, again and again ───────────────────────
    const first = await post();
    const second = await post();
    const burst = await Promise.all(Array.from({ length: 5 }, post));

    expect(first.status).toBe(201);
    expect([second, ...burst].map((response) => response.status)).toEqual(Array(6).fill(200));
    const { campaignId } = dataOf<ScheduleResult>(first);
    for (const replay of [second, ...burst]) {
      expect(dataOf<ScheduleResult>(replay)).toMatchObject({ campaignId, replayed: true });
    }

    // One campaign.
    expect(await db.emailCampaign.count()).toBe(1);

    // ── Layer 2, the database: one row per recipient ───────────────────────────────
    const emails = await db.email.findMany({ where: { campaignId }, orderBy: { sequence: 'asc' } });
    expect(emails.map((email) => email.recipient)).toEqual(RECIPIENTS);
    expect(await db.email.count()).toBe(RECIPIENTS.length);

    // ── Layer 3, the queue: every job added again, three different ways ────────────
    const jobsBefore = await queue.getJobs(['delayed']);
    const dueBefore = new Map(
      jobsBefore.map((job) => [job.id, job.timestamp + (job.opts.delay ?? 0)]),
    );
    const dataFor = (email: (typeof emails)[number]) => ({
      emailId: email.id,
      campaignId: email.campaignId,
      senderId: email.senderId,
      userId: email.userId,
      scheduledAt: email.scheduledAt.toISOString(),
    });

    // Directly, due immediately: if this were accepted, the email would go out early.
    for (const email of emails) {
      await queue.add(SEND_EMAIL_JOB, dataFor(email), { jobId: emailJobId(email.id), delay: 0 });
    }
    // Through the application's own enqueue routine.
    await enqueuer.enqueuePending();
    // And as the startup repair would after a crash that lost the "enqueued" marks.
    await db.email.updateMany({ where: { campaignId }, data: { enqueuedAt: null } });
    await Promise.all([enqueuer.enqueuePending(), enqueuer.enqueuePending()]);

    // One job per email, each exactly as it was first created.
    const jobsAfter = await queue.getJobs(['delayed', 'waiting', 'active', 'prioritized']);
    expect(jobsAfter.map((job) => job.id).sort()).toEqual(
      emails.map((email) => emailJobId(email.id)).sort(),
    );
    for (const job of jobsAfter) {
      expect(job.timestamp + (job.opts.delay ?? 0)).toBe(dueBefore.get(job.id));
    }
    expect(server().sessions).toHaveLength(0);

    // ── Layer 4, the worker: as if layer 3 had failed ──────────────────────────────
    // Two more jobs per email under other IDs. Deterministic IDs make this
    // impossible in normal operation; it is done here on purpose so that the
    // workers really do face three jobs for every email.
    for (const email of emails) {
      for (const copy of [1, 2]) {
        await queue.add(SEND_EMAIL_JOB, dataFor(email), {
          jobId: `duplicate-${copy}-${email.id}`,
          delay: Math.max(0, email.scheduledAt.getTime() - Date.now()),
        });
      }
    }
    // And the mail server turns the first two attempts away, so there are
    // retried attempts in the mix as well.
    server().at('RCPT', '450 4.2.1 Mailbox busy, try again', { times: 2 });

    await startWorkers(3);
    await waitFor(
      async () => (await db.email.count({ where: { campaignId, status: 'SENT' } })) === 6,
      { timeoutMs: 15_000, what: 'all six emails to be sent' },
    );
    await queueIsIdle();

    // ── One send per email ────────────────────────────────────────────────────────
    expect(acceptedPerRecipient()).toEqual(once);
    // The message body left this system six times in total: nothing was
    // transmitted that the server then had to turn down.
    expect(server().bodiesReceived()).toBe(RECIPIENTS.length);
    const messageIds = server().accepted.map(
      (message) => /^Message-ID: (\S+)/m.exec(message.raw)?.[1],
    );
    expect(messageIds.sort()).toEqual(emails.map((email) => `<${email.id}@test.local>`).sort());

    const rows = await db.email.findMany({ where: { campaignId } });
    expect(rows.every((row) => row.status === 'SENT' && row.claimToken === null)).toBe(true);
    // Six successful attempts plus the two the server turned away.
    expect(rows.reduce((sum, row) => sum + row.attemptCount, 0)).toBe(RECIPIENTS.length + 2);
    expect(logs.byEvent('EMAIL_SENT')).toHaveLength(RECIPIENTS.length);
    expect(logs.byEvent('EMAIL_RETRY_SCHEDULED')).toHaveLength(2);
    // 18 jobs ran for 6 emails. The 12 that lost say so.
    expect(logs.byEvent('EMAIL_CLAIM_SKIPPED').length).toBeGreaterThanOrEqual(12);

    // ── And after it is all over, repeating changes nothing ───────────────────────
    const late = await post();
    expect(late.status).toBe(200);
    expect(dataOf<ScheduleResult>(late)).toMatchObject({ campaignId, replayed: true });
    await db.email.updateMany({ where: { campaignId }, data: { enqueuedAt: null } });
    await enqueuer.enqueuePending();
    for (const email of emails) {
      await queue.add(SEND_EMAIL_JOB, dataFor(email), { jobId: `late-${email.id}` });
    }
    await queueIsIdle();

    expect(await db.emailCampaign.count()).toBe(1);
    expect(await db.email.count()).toBe(RECIPIENTS.length);
    expect(acceptedPerRecipient()).toEqual(once);
    expect(server().bodiesReceived()).toBe(RECIPIENTS.length);
  });

  it('sends each email once when identical requests arrive together while workers are running', async () => {
    const { agent, user } = await loginAs(app);
    const sender = await createLocalSmtpSender(db, config, server(), { userId: user.id });
    await startWorkers(3);
    const key = randomUUID();
    const body = {
      senderId: sender.id,
      subject: 'Hello',
      bodyHtml: '<p>Hello</p>',
      recipients: RECIPIENTS,
      // Due at once: the first request's emails are being sent while the others are still arriving.
      delaySeconds: 0,
      hourlyLimit: 200,
    };

    const responses = await Promise.all(
      Array.from({ length: 8 }, () =>
        agent.post('/api/emails/schedule').set('Idempotency-Key', key).send(body),
      ),
    );

    expect(responses.map((response) => response.status).sort()).toEqual([
      200, 200, 200, 200, 200, 200, 200, 201,
    ]);
    expect(new Set(responses.map((r) => dataOf<ScheduleResult>(r).campaignId)).size).toBe(1);
    await waitFor(async () => (await db.email.count({ where: { status: 'SENT' } })) === 6, {
      timeoutMs: 15_000,
      what: 'all six emails to be sent',
    });
    await queueIsIdle();

    expect(await db.emailCampaign.count()).toBe(1);
    expect(await db.email.count()).toBe(RECIPIENTS.length);
    expect(acceptedPerRecipient()).toEqual(once);
    expect(server().bodiesReceived()).toBe(RECIPIENTS.length);
  });

  it('by contrast, the same request without a key is two campaigns: the key is what makes it one', async () => {
    const { agent, user } = await loginAs(app);
    const sender = await createLocalSmtpSender(db, config, server(), { userId: user.id });
    await startWorkers(1);
    const body = {
      senderId: sender.id,
      subject: 'Hello',
      bodyHtml: '<p>Hello</p>',
      recipients: ['ada@example.com'],
      delaySeconds: 0,
      hourlyLimit: 200,
    };

    await agent.post('/api/emails/schedule').send(body);
    await agent.post('/api/emails/schedule').send(body);
    await waitFor(async () => (await db.email.count({ where: { status: 'SENT' } })) === 2);

    expect(await db.emailCampaign.count()).toBe(2);
    expect(acceptedPerRecipient()).toEqual({ 'ada@example.com': 2 });
  });
});
