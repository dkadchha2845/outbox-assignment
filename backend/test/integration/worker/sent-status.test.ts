import { describe, expect, it } from 'vitest';
import type { ScheduleResult } from '../../../src/modules/campaigns/schedule.service.js';
import { useTestApp } from '../../helpers/app.js';
import { loginAs, twoUsers } from '../../helpers/auth.js';
import { dataOf } from '../../helpers/http.js';
import { waitFor } from '../../helpers/queue.js';
import { createLocalSmtpSender, localSmtpTransport } from '../../helpers/smtp-sender.js';
import { useSmtpServer } from '../../helpers/smtp-server.js';
import { useTestWorkers } from '../../helpers/worker.js';
import type TestAgent from 'supertest/lib/agent.js';

/**
 * What is on the email's row after the worker has sent it over SMTP: the
 * outcome, when, under which Message-ID, what the server said, and where the
 * message can be viewed.
 */

/** How Ethereal words an acceptance. */
const ETHEREAL_REPLY = '250 Accepted [STATUS=new MSGID=Zx9.abc-DEF_123]';

describe('the row of an email sent over SMTP', () => {
  const { app, db, config, logs } = useTestApp();
  const workers = useTestWorkers({ db, logger: logs.logger });
  const server = useSmtpServer();

  /** Schedules one email through the API, runs a worker, and waits for it to leave SCHEDULED. */
  const sendOne = async (agent: TestAgent, userId: string) => {
    const sender = await createLocalSmtpSender(db, config, server(), { userId });
    await workers.start({ transport: localSmtpTransport(config) });
    const requestedAt = new Date();

    const response = await agent.post('/api/emails/schedule').send({
      senderId: sender.id,
      subject: 'Meeting follow-up',
      bodyHtml: '<p>Hi, just following up.</p>',
      recipients: ['ada@example.com'],
      delaySeconds: 2,
      hourlyLimit: 200,
    });
    const { campaignId } = dataOf<ScheduleResult>(response);

    const row = await waitFor(
      async () => {
        const email = await db.email.findFirstOrThrow({ where: { campaignId } });
        return email.status === 'SENT' || email.status === 'FAILED' ? email : null;
      },
      { what: 'the email to be sent' },
    );
    return { row, sender, requestedAt };
  };

  it('has SENT, sentAt, messageId, smtpResponse, and previewUrl', async () => {
    server().at('BODY', ETHEREAL_REPLY);
    const { agent, user } = await loginAs(app);

    const { row, requestedAt } = await sendOne(agent, user.id);

    expect(row).toMatchObject({
      status: 'SENT',
      messageId: `<${row.id}@test.local>`,
      smtpResponse: ETHEREAL_REPLY,
      previewUrl: 'https://ethereal.email/message/Zx9.abc-DEF_123',
    });
    expect(row.sentAt).toBeInstanceOf(Date);
    expect(row.sentAt?.getTime()).toBeGreaterThanOrEqual(requestedAt.getTime());
    expect(row.sentAt?.getTime()).toBeLessThanOrEqual(Date.now());
  });

  it('records the Message-ID the server actually received', async () => {
    const { agent, user } = await loginAs(app);

    const { row } = await sendOne(agent, user.id);

    const onTheWire = /^Message-ID: (\S+)$/m.exec(
      server().accepted[0]?.raw.replace(/\r\n/g, '\n') ?? '',
    );
    expect(onTheWire?.[1]).toBe(row.messageId);
  });

  it('is finished: finalized at the send time, no claim left, no failure fields', async () => {
    const { agent, user } = await loginAs(app);

    const { row } = await sendOne(agent, user.id);

    expect(row).toMatchObject({
      status: 'SENT',
      attemptCount: 1,
      claimToken: null,
      failedAt: null,
      failureCode: null,
      failureReason: null,
      deferredUntil: null,
    });
    expect(row.finalizedAt).toEqual(row.sentAt);
    // The claim was taken just before the send, the result recorded just after.
    expect(row.processingStartedAt).toBeInstanceOf(Date);
    expect(row.processingStartedAt?.getTime()).toBeLessThanOrEqual(row.sentAt?.getTime() ?? 0);
    // Created at version 1, then two status changes: claimed, sent.
    expect(row.version).toBe(3);
  });

  it('has no preview address when the server is not one that offers previews', async () => {
    const { agent, user } = await loginAs(app);

    const { row } = await sendOne(agent, user.id);

    expect(row).toMatchObject({ status: 'SENT', smtpResponse: '250 2.0.0 Accepted' });
    expect(row.previewUrl).toBeNull();
  });

  it('does not store a preview address that is not an Ethereal message address', async () => {
    server().at('BODY', '250 Accepted [STATUS=new MSGID="><img/src=x/onerror=alert(1)>]');
    const { agent, user } = await loginAs(app);

    const { row } = await sendOne(agent, user.id);

    expect(row.status).toBe('SENT');
    expect(row.previewUrl).toBeNull();
  });

  it('keeps a very long server reply to a bounded length', async () => {
    const reply = `250 2.0.0 Accepted ${'x'.repeat(900)}`;
    server().at('BODY', reply);
    const { agent, user } = await loginAs(app);

    const { row } = await sendOne(agent, user.id);

    expect(row.status).toBe('SENT');
    expect(row.smtpResponse).toHaveLength(500);
    expect(row.smtpResponse?.startsWith('250 2.0.0 Accepted xxx')).toBe(true);
  });

  it('shows the owner the Message-ID and the preview address, and nobody else', async () => {
    server().at('BODY', ETHEREAL_REPLY);
    const { alice, bob } = await twoUsers(app);

    const { row } = await sendOne(alice.agent, alice.user.id);

    const mine = await alice.agent.get(`/api/emails/${row.id}`);
    expect(dataOf(mine)).toMatchObject({
      status: 'sent',
      messageId: row.messageId,
      previewUrl: 'https://ethereal.email/message/Zx9.abc-DEF_123',
      sentAt: row.sentAt?.toISOString(),
    });
    // An Ethereal preview link is readable by anyone who has it.
    const theirs = await bob.agent.get(`/api/emails/${row.id}`);
    expect(theirs.status).toBe(404);
    expect(theirs.text).not.toContain('ethereal.email/message');
  });

  it('logs the send with the Message-ID and the IDs that identify it', async () => {
    const { agent, user } = await loginAs(app);

    const { row, sender } = await sendOne(agent, user.id);

    expect(logs.byEvent('EMAIL_SENT')).toMatchObject([
      {
        emailId: row.id,
        campaignId: row.campaignId,
        senderId: sender.id,
        jobId: `email-${row.id}`,
        messageId: row.messageId,
        attempt: 1,
      },
    ]);
  });
});
