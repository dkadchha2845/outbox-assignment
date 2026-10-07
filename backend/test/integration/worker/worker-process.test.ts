import { afterEach, describe, expect, it } from 'vitest';
import { createEmailRepository } from '../../../src/modules/emails/email.repository.js';
import { createEmailEnqueuer } from '../../../src/queues/enqueue.js';
import { emailJobId } from '../../../src/queues/names.js';
import { useTestDatabase } from '../../helpers/db.js';
import { testConfig, testEnv } from '../../helpers/config.js';
import { createCampaign, createEmail } from '../../helpers/factories.js';
import { startProcess, type RunningProcess } from '../../helpers/process.js';
import { useTestQueue, waitFor } from '../../helpers/queue.js';
import { useTestRedis } from '../../helpers/redis.js';
import { createLocalSmtpSender } from '../../helpers/smtp-sender.js';
import { TEST_SMTP_CREDENTIALS, useSmtpServer } from '../../helpers/smtp-server.js';

/**
 * The real worker entry point, `src/worker.ts`, as its own operating-system
 * process. The API is not involved: jobs are put on the queue directly.
 */
describe('worker process', () => {
  const db = useTestDatabase();
  useTestRedis();
  const { queue } = useTestQueue();
  const enqueuer = createEmailEnqueuer({ queue, emails: createEmailRepository(db) });
  const processes: RunningProcess[] = [];

  const startWorker = (env: Record<string, string> = {}): RunningProcess => {
    const running = startProcess(
      'src/worker.ts',
      testEnv({ LOG_LEVEL: 'info', MAIL_TRANSPORT: 'stream', ...env }),
    );
    processes.push(running);
    return running;
  };

  afterEach(() => {
    for (const running of processes.splice(0)) {
      if (running.child.exitCode === null) running.child.kill('SIGKILL');
    }
  });

  it('starts, reports its settings, and waits for jobs', async () => {
    const worker = startWorker({ WORKER_CONCURRENCY: '7' });

    await worker.waitForOutput('WORKER_STARTED');

    expect(worker.output()).toMatch(
      /"event":"WORKER_STARTED","concurrency":7,"mailTransport":"stream"/,
    );
    expect(worker.output()).toContain('"service":"worker"');
  });

  it('starts with the SMTP transport, which is the default', async () => {
    const worker = startWorker({ MAIL_TRANSPORT: '' });

    await worker.waitForOutput('WORKER_STARTED');

    expect(worker.output()).toMatch(/"event":"WORKER_STARTED",[^\n]*"mailTransport":"smtp"/);
    worker.child.kill('SIGTERM');
    expect(await worker.exited).toBe(0);
    expect(worker.output()).not.toContain('SHUTDOWN_STEP_FAILED');
  });

  it('fails an email whose sender has no readable mailbox password, without retrying', async () => {
    // The factory's sender carries a placeholder where the encrypted password goes.
    const email = await createEmail(db, { scheduledAt: new Date(Date.now() - 1000) });
    await enqueuer.enqueuePending();

    const worker = startWorker({ MAIL_TRANSPORT: 'smtp' });
    await worker.waitForOutput('EMAIL_FAILED');

    const row = await db.email.findUniqueOrThrow({ where: { id: email.id } });
    expect(row).toMatchObject({
      status: 'FAILED',
      attemptCount: 1,
      failureCode: 'SMTP_PERMANENT',
      failureReason: "The sender's mailbox password could not be read.",
    });
    expect(worker.output()).not.toContain('EMAIL_RETRY_SCHEDULED');
  });

  it('sends an email that was scheduled before the worker existed', async () => {
    // Scheduled first, with nothing running to process it.
    const email = await createEmail(db, { scheduledAt: new Date(Date.now() - 1000) });
    await enqueuer.enqueuePending();
    expect(await (await queue.getJob(emailJobId(email.id)))?.getState()).toBe('waiting');

    const worker = startWorker();
    await worker.waitForOutput('EMAIL_SENT');

    const row = await db.email.findUniqueOrThrow({ where: { id: email.id } });
    expect(row).toMatchObject({ status: 'SENT', attemptCount: 1 });
    expect(row.messageId).toBe(`<${email.id}@ethereal.email>`);
    expect(worker.output()).toContain(`"emailId":"${email.id}"`);
  });

  it('sends a delayed email when its time comes, not before', async () => {
    const worker = startWorker();
    await worker.waitForOutput('WORKER_STARTED');
    const dueAt = new Date(Date.now() + 1500);
    const email = await createEmail(db, { scheduledAt: dueAt });
    await enqueuer.enqueuePending();

    await new Promise((resolve) => setTimeout(resolve, 600));
    expect((await db.email.findUniqueOrThrow({ where: { id: email.id } })).status).toBe(
      'SCHEDULED',
    );

    const sent = await waitFor(
      async () => {
        const row = await db.email.findUniqueOrThrow({ where: { id: email.id } });
        return row.status === 'SENT' ? row : null;
      },
      { timeoutMs: 6000, what: 'the delayed email to be sent' },
    );
    expect(sent.sentAt?.getTime()).toBeGreaterThanOrEqual(dueAt.getTime());
  });

  it.each(['SIGTERM', 'SIGINT'] as const)('exits 0 on %s', async (signal) => {
    const worker = startWorker();
    await worker.waitForOutput('WORKER_STARTED');

    worker.child.kill(signal);

    expect(await worker.exited).toBe(0);
    expect(worker.output()).toContain('"event":"SHUTDOWN_COMPLETED"');
    expect(worker.output()).not.toContain('SHUTDOWN_STEP_FAILED');
  });

  it('refuses to start with an invalid setting, naming it', async () => {
    const worker = startWorker({ WORKER_CONCURRENCY: 'many' });

    expect(await worker.exited).toBe(1);
    expect(worker.output()).toContain('WORKER_CONCURRENCY:');
    expect(worker.output()).not.toContain('WORKER_STARTED');
  });

  it('refuses to start when the database is unreachable', async () => {
    const worker = startWorker({
      DATABASE_URL: 'postgresql://nobody:secret-password@127.0.0.1:1/nowhere',
    });

    expect(await worker.exited).toBe(1);
    expect(worker.output()).toContain('"event":"WORKER_START_FAILED"');
    expect(worker.output()).not.toContain('secret-password');
  });

  describe('with a mail server that speaks TLS', () => {
    const server = useSmtpServer({ tls: true });

    const dueEmailOnLocalServer = async () => {
      const sender = await createLocalSmtpSender(db, testConfig(), server());
      const campaign = await createCampaign(db, { senderId: sender.id });
      const email = await createEmail(db, {
        campaignId: campaign.id,
        scheduledAt: new Date(Date.now() - 1000),
      });
      await enqueuer.enqueuePending();
      return email;
    };

    it('sends over TLS, exactly as configured for production, when it trusts the server', async () => {
      const email = await dueEmailOnLocalServer();

      const worker = startWorker({
        MAIL_TRANSPORT: 'smtp',
        NODE_EXTRA_CA_CERTS: server().caFile ?? '',
      });
      await worker.waitForOutput('"event":"EMAIL_SENT"');

      expect(server().accepted).toHaveLength(1);
      expect(server().sessions[0]?.auth).toEqual(TEST_SMTP_CREDENTIALS);
      expect((await db.email.findUniqueOrThrow({ where: { id: email.id } })).status).toBe('SENT');
    });

    it('refuses a mail server whose certificate it cannot verify, and sends it nothing', async () => {
      const email = await dueEmailOnLocalServer();

      // The same server, but the worker has not been told to trust its certificate.
      const worker = startWorker({ MAIL_TRANSPORT: 'smtp' });
      await worker.waitForOutput('"event":"EMAIL_RETRY_SCHEDULED"');

      // The TLS handshake was abandoned: no SMTP was spoken, so no password was sent.
      expect(server().sessions.every((session) => session.commands.length === 0)).toBe(true);
      expect(server().sessions.every((session) => session.auth === null)).toBe(true);
      expect(server().accepted).toHaveLength(0);
      const row = await db.email.findUniqueOrThrow({ where: { id: email.id } });
      expect(row).toMatchObject({
        status: 'SCHEDULED',
        failureReason: 'Could not connect to the mail server (ESOCKET).',
      });
    });
  });
});
