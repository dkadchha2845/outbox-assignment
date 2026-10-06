import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { createSecretBox } from '../../src/lib/crypto.js';
import type { ScheduleResult } from '../../src/modules/campaigns/schedule.service.js';
import { createMailTransport } from '../../src/modules/mail/index.js';
import { createEtherealProvisioner } from '../../src/modules/senders/ethereal.provisioner.js';
import type { SenderView } from '../../src/modules/senders/sender.service.js';
import { smtpPasswordReader } from '../../src/modules/senders/smtp-password.js';
import { useTestApp } from '../helpers/app.js';
import { loginAs } from '../helpers/auth.js';
import { TEST_LOGIN_SECRET, testConfig, testEnv } from '../helpers/config.js';
import { useTestDatabase } from '../helpers/db.js';
import { dataOf } from '../helpers/http.js';
import { liveEtherealTestsEnabled } from '../helpers/live.js';
import { freePort, startProcess, type RunningProcess } from '../helpers/process.js';
import { waitFor } from '../helpers/queue.js';
import { useTestRedis } from '../helpers/redis.js';
import { useTestWorkers } from '../helpers/worker.js';

/**
 * AT-2 against the real Ethereal service. Skipped unless LIVE_ETHEREAL_TESTS=1
 * (`npm run test:live -w backend`).
 *
 * Nothing is replaced: the sender's mailbox is created at Ethereal through the
 * API, the transport is the one the worker process builds for
 * MAIL_TRANSPORT=smtp (TLS required), and the message is then read back from
 * Ethereal's web inbox.
 */
describe.skipIf(!liveEtherealTestsEnabled())('[live] AT-2: an email arrives at Ethereal', () => {
  const { app, db, config, logs } = useTestApp({
    overrides: { mailboxProvisioner: createEtherealProvisioner() },
  });
  const workers = useTestWorkers({ db, logger: logs.logger });

  it('is sent by the worker, recorded as SENT, and readable in the Ethereal inbox', async () => {
    const { agent } = await loginAs(app);
    const subject = `Live check ${new Date().toISOString()}`;

    // A real mailbox, created through the API.
    const created = await agent.post('/api/senders').send({ displayName: 'Oliver Brown' });
    expect(created.status).toBe(201);
    const sender = dataOf<SenderView>(created);
    expect(sender.email).toMatch(/@ethereal\.email$/);

    // The worker, with the transport exactly as the worker process builds it.
    await workers.start({
      transport: createMailTransport(testConfig({ MAIL_TRANSPORT: 'smtp' }), {
        readSmtpPassword: smtpPasswordReader(createSecretBox(config.encryptionKey)),
      }),
    });

    const response = await agent.post('/api/emails/schedule').send({
      senderId: sender.id,
      subject,
      bodyHtml: '<p>Hi <strong>Ada</strong>, this is the scheduler checking in.</p>',
      recipients: ['ada.lovelace@example.com'],
      delaySeconds: 2,
      hourlyLimit: 200,
    });
    expect(response.status).toBe(201);
    const { campaignId } = dataOf<ScheduleResult>(response);

    const row = await waitFor(
      async () => {
        const email = await db.email.findFirstOrThrow({ where: { campaignId } });
        if (email.status === 'FAILED') {
          throw new Error(`The email failed: ${email.failureCode} ${email.failureReason}`);
        }
        return email.status === 'SENT' ? email : null;
      },
      { timeoutMs: 30_000, intervalMs: 200, what: 'the email to be sent through Ethereal' },
    );

    expect(row.messageId).toBe(`<${row.id}@ethereal.email>`);
    expect(row.sentAt).toBeInstanceOf(Date);
    expect(row.attemptCount).toBe(1);
    // Ethereal's own acceptance, with its ID for the message.
    expect(row.smtpResponse).toMatch(/^250 .*\[STATUS=new MSGID=\S+\]$/);
    expect(row.previewUrl).toMatch(/^https:\/\/ethereal\.email\/message\/\S+$/);

    // The message is really there: read it back from Ethereal's web inbox.
    const page = await fetch(row.previewUrl ?? '', { signal: AbortSignal.timeout(15_000) });
    expect(page.status).toBe(200);
    const html = await page.text();
    expect(html).toContain(subject);
    expect(html).toContain('ada.lovelace@example.com');
    expect(html).toContain(sender.email);
  }, 60_000);
});

/**
 * The same, with nothing in this test process but an HTTP client: the API and
 * the worker are the real entry points, `src/server.ts` and `src/worker.ts`,
 * each started as its own operating-system process, as they run in production.
 */
describe.skipIf(!liveEtherealTestsEnabled())(
  '[live] AT-2: the API process and the worker process, through Ethereal',
  () => {
    const db = useTestDatabase();
    useTestRedis();
    const processes: RunningProcess[] = [];

    afterEach(async () => {
      for (const running of processes.splice(0)) {
        if (running.child.exitCode === null) running.child.kill('SIGTERM');
        await running.exited;
      }
    });

    it('schedules over HTTP, sends from the worker process, and the message is at Ethereal', async () => {
      const port = await freePort();
      const env = testEnv({ PORT: String(port), LOG_LEVEL: 'info', MAIL_TRANSPORT: 'smtp' });
      const api = startProcess('src/server.ts', env);
      const worker = startProcess('src/worker.ts', env);
      processes.push(api, worker);
      await Promise.all([api.waitForOutput('API_STARTED'), worker.waitForOutput('WORKER_STARTED')]);
      expect(worker.output()).toMatch(/"mailTransport":"smtp"/);

      const agent = request.agent(`http://127.0.0.1:${port}`);
      const login = await agent
        .post('/auth/test-login')
        .send({ secret: TEST_LOGIN_SECRET, email: 'live.check@example.com', name: 'Live Check' });
      expect(login.status).toBe(200);

      // The API process creates the mailbox at Ethereal itself.
      const created = await agent.post('/api/senders').send({ displayName: 'Live Check' });
      expect(created.status).toBe(201);
      const sender = dataOf<SenderView>(created);

      const subject = `Two-process live check ${new Date().toISOString()}`;
      const scheduled = await agent.post('/api/emails/schedule').send({
        senderId: sender.id,
        subject,
        bodyHtml: '<p>Scheduled over HTTP, sent by a separate worker process.</p>',
        recipients: ['grace.hopper@example.com'],
        delaySeconds: 2,
        hourlyLimit: 200,
      });
      expect(scheduled.status).toBe(201);

      await worker.waitForOutput('"event":"EMAIL_SENT"', 30_000);

      const row = await db.email.findFirstOrThrow();
      expect(row).toMatchObject({
        status: 'SENT',
        attemptCount: 1,
        recipient: 'grace.hopper@example.com',
      });
      expect(row.messageId).toBe(`<${row.id}@ethereal.email>`);
      expect(row.previewUrl).toMatch(/^https:\/\/ethereal\.email\/message\/\S+$/);

      // What the dashboard will show, from the API process.
      const detail = await agent.get(`/api/emails/${row.id}`);
      expect(dataOf(detail)).toMatchObject({ status: 'sent', previewUrl: row.previewUrl });

      const page = await fetch(row.previewUrl ?? '', { signal: AbortSignal.timeout(15_000) });
      expect(page.status).toBe(200);
      expect(await page.text()).toContain(subject);

      // Neither process logged the mailbox password, in any form.
      const stored = await db.sender.findUniqueOrThrow({ where: { id: sender.id } });
      for (const output of [api.output(), worker.output()]) {
        expect(output).not.toContain(stored.smtpPassEncrypted);
        expect(output).not.toMatch(/"pass(word)?":/i);
      }

      worker.child.kill('SIGTERM');
      expect(await worker.exited).toBe(0);
      expect(worker.output()).not.toContain('SHUTDOWN_STEP_FAILED');
    }, 90_000);
  },
);
