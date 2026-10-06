import { describe, expect, it } from 'vitest';
import { createSecretBox } from '../../src/lib/crypto.js';
import { newId } from '../../src/lib/ids.js';
import type { ScheduleResult } from '../../src/modules/campaigns/schedule.service.js';
import { createSmtpTransport } from '../../src/modules/mail/smtp.transport.js';
import {
  smtpPasswordContext,
  smtpPasswordReader,
} from '../../src/modules/senders/smtp-password.js';
import { emailJobId } from '../../src/queues/names.js';
import { useTestApp } from '../helpers/app.js';
import { loginAs } from '../helpers/auth.js';
import { testConfig } from '../helpers/config.js';
import { createSender } from '../helpers/factories.js';
import { dataOf } from '../helpers/http.js';
import { waitFor } from '../helpers/queue.js';
import { TEST_SMTP_CREDENTIALS, useSmtpServer } from '../helpers/smtp-server.js';
import { useTestWorkers } from '../helpers/worker.js';

/**
 * AT-2 — The worker sends the email.
 *
 *   The worker processes the job.
 *   Expected: an SMTP send occurs, and the row has status SENT, a sentAt, and
 *   a messageId.
 *
 * Everything here is the real thing except the mail server, which is a local
 * SMTP server: the API, the queue in Redis, a real worker, the real SMTP
 * transport over a real TCP connection, and PostgreSQL. The same path against
 * the real Ethereal service is at-02-ethereal.live.test.ts.
 */
describe('AT-2: the worker sends the email', () => {
  const { app, db, queue, config, logs } = useTestApp({
    // Lets a test schedule several emails without waiting two seconds between them.
    configure: () => testConfig({ MIN_SEND_DELAY_MS: '0' }),
  });
  const workers = useTestWorkers({ db, logger: logs.logger });
  const server = useSmtpServer();
  const secrets = createSecretBox(config.encryptionKey);

  /** A sender whose mailbox is on the local SMTP server, with its password stored encrypted. */
  const senderFor = (userId: string) => {
    const id = newId();
    return createSender(db, {
      id,
      userId,
      email: 'oliver.brown@test.local',
      displayName: 'Oliver Brown',
      smtpHost: server().host,
      smtpPort: server().port,
      smtpSecure: false,
      smtpUser: TEST_SMTP_CREDENTIALS.user,
      smtpPassEncrypted: secrets.encrypt(TEST_SMTP_CREDENTIALS.pass, smtpPasswordContext(id)),
    });
  };

  const startWorker = () =>
    workers.start({
      transport: createSmtpTransport({
        readPassword: smtpPasswordReader(secrets),
        // The local server has no TLS. Production wiring requires it.
        requireTls: false,
      }),
    });

  it('sends a scheduled email over SMTP and records it as sent', async () => {
    const { agent, user } = await loginAs(app);
    const sender = await senderFor(user.id);
    await startWorker();
    const startAt = new Date(Date.now() + 1200);

    // --- Scheduled through the API --------------------------------------------------
    const response = await agent.post('/api/emails/schedule').send({
      senderId: sender.id,
      subject: 'Meeting follow-up',
      bodyHtml: '<p>Hi <strong>Ada</strong>, just wanted to follow up on our meeting.</p>',
      recipients: ['ada@example.com'],
      startAt: startAt.toISOString(),
      delaySeconds: 2,
      hourlyLimit: 200,
    });
    expect(response.status).toBe(201);
    const { campaignId } = dataOf<ScheduleResult>(response);
    const email = await db.email.findFirstOrThrow({ where: { campaignId } });
    expect(email.status).toBe('SCHEDULED');
    expect(server().sessions).toHaveLength(0);

    // --- The worker processes the job -------------------------------------------------
    await waitFor(async () => (await queue.getJobState(emailJobId(email.id))) === 'completed', {
      what: 'the job to complete',
    });
    const job = await queue.getJob(emailJobId(email.id));
    expect(job?.returnvalue).toEqual({ outcome: 'sent', messageId: `<${email.id}@test.local>` });
    expect(job?.attemptsMade).toBe(1);

    // --- An SMTP send occurred ---------------------------------------------------------
    expect(server().sessions).toHaveLength(1);
    expect(server().sessions[0]?.auth).toEqual(TEST_SMTP_CREDENTIALS);
    expect(server().accepted).toHaveLength(1);
    const received = server().accepted[0];
    expect(received).toMatchObject({ from: 'oliver.brown@test.local', to: ['ada@example.com'] });
    expect(received?.raw).toContain(`Message-ID: <${email.id}@test.local>`);
    expect(received?.raw).toContain('From: Oliver Brown <oliver.brown@test.local>');
    expect(received?.raw).toContain('Subject: Meeting follow-up');
    expect(received?.raw).toMatch(/Content-Type: text\/plain/);
    expect(received?.raw).toContain('Hi Ada, just wanted to follow up on our meeting.');
    expect(received?.raw).toMatch(/Content-Type: text\/html/);
    expect(received?.raw).toContain('<p>Hi <strong>Ada</strong>, just wanted to follow up');

    // --- The row is SENT, with a sentAt and a messageId ---------------------------------
    const row = await db.email.findUniqueOrThrow({ where: { id: email.id } });
    expect(row).toMatchObject({
      status: 'SENT',
      messageId: `<${email.id}@test.local>`,
      attemptCount: 1,
    });
    expect(row.sentAt).toBeInstanceOf(Date);
    // Not before its time.
    expect(row.sentAt?.getTime()).toBeGreaterThanOrEqual(startAt.getTime());

    // --- And the API reports it ----------------------------------------------------------
    const sent = dataOf<{ id: string; status: string }[]>(await agent.get('/api/emails/sent'));
    expect(sent).toMatchObject([{ id: email.id, status: 'sent' }]);
    expect(dataOf(await agent.get('/api/emails/counts'))).toMatchObject({ scheduled: 0, sent: 1 });
  });

  it('sends every email of a campaign once, each to its own recipient', async () => {
    const { agent, user } = await loginAs(app);
    const sender = await senderFor(user.id);
    await startWorker();
    const recipients = ['ada@example.com', 'grace@example.com', 'alan@example.com'];

    const response = await agent.post('/api/emails/schedule').send({
      senderId: sender.id,
      subject: 'Hello',
      bodyHtml: '<p>Hello</p>',
      recipients,
      delaySeconds: 0,
      hourlyLimit: 200,
    });
    const { campaignId } = dataOf<ScheduleResult>(response);

    await waitFor(
      async () => (await db.email.count({ where: { campaignId, status: 'SENT' } })) === 3,
      { what: 'all three emails to be sent' },
    );

    expect(
      server()
        .accepted.map((message) => message.to[0])
        .sort(),
    ).toEqual([...recipients].sort());
    expect(server().bodiesReceived()).toBe(3);
    const messageIds = server().accepted.map(
      (message) => /Message-ID: (\S+)/.exec(message.raw)?.[1],
    );
    expect(new Set(messageIds).size).toBe(3);
  });

  it('never puts the SMTP password in a log', async () => {
    const { agent, user } = await loginAs(app);
    const sender = await senderFor(user.id);
    await startWorker();

    const response = await agent.post('/api/emails/schedule').send({
      senderId: sender.id,
      subject: 'Hello',
      bodyHtml: '<p>Hello</p>',
      recipients: ['ada@example.com'],
      delaySeconds: 0,
      hourlyLimit: 200,
    });
    const { campaignId } = dataOf<ScheduleResult>(response);
    await waitFor(
      async () => (await db.email.count({ where: { campaignId, status: 'SENT' } })) === 1,
    );

    expect(logs.byEvent('EMAIL_SENT')).toHaveLength(1);
    expect(logs.raw()).not.toContain(TEST_SMTP_CREDENTIALS.pass);
    expect(logs.raw()).not.toContain(sender.smtpPassEncrypted);
  });
});
