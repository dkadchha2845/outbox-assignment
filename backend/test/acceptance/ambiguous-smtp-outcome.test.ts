import type TestAgent from 'supertest/lib/agent.js';
import { describe, expect, it } from 'vitest';
import type { ScheduleResult } from '../../src/modules/campaigns/schedule.service.js';
import { emailJobId } from '../../src/queues/names.js';
import { useTestApp } from '../helpers/app.js';
import { loginAs } from '../helpers/auth.js';
import { testConfig } from '../helpers/config.js';
import { dataOf } from '../helpers/http.js';
import { waitFor } from '../helpers/queue.js';
import { createLocalSmtpSender, localSmtpTransport } from '../helpers/smtp-sender.js';
import { useSmtpServer } from '../helpers/smtp-server.js';
import { useTestWorkers } from '../helpers/worker.js';

/**
 * When nobody can know whether an email was delivered, it is not sent again.
 *
 * The mail server and the database are two systems with no transaction across
 * them. If the connection is lost after the message has been transmitted and
 * before the server's answer arrives, the server may have stored the message
 * or may not have, and there is no way to ask. Sending again risks a duplicate;
 * not sending risks a gap. This system takes the gap, marks the email failed
 * with a code that says exactly why, and leaves the decision to a person
 * (README, "Delivery guarantees").
 *
 * These tests go from the API to the mail server and back to what the user is
 * shown, on both sides of that line.
 */

/** Enough time for any retry to have happened (the backoff here is 40 ms, then 80 ms). */
const WELL_PAST_ANY_RETRY_MS = 600;

describe('an SMTP outcome that cannot be known', () => {
  const { app, db, queue, config, logs } = useTestApp({
    configure: () => testConfig({ MIN_SEND_DELAY_MS: '0' }),
    queue: { attempts: 4, backoffMs: 40 },
  });
  const workers = useTestWorkers({ db, logger: logs.logger });
  const server = useSmtpServer();

  /** Logs in, starts a worker, schedules one email through the API, and waits for its final status. */
  const scheduleOne = async (recipient = 'ada@example.com') => {
    const { agent, user } = await loginAs(app);
    const sender = await createLocalSmtpSender(db, config, server(), { userId: user.id });
    await workers.start({
      transport: localSmtpTransport(config, {
        timeouts: { connectionMs: 400, greetingMs: 300, socketMs: 300 },
      }),
    });
    const response = await agent.post('/api/emails/schedule').send({
      senderId: sender.id,
      subject: 'Meeting follow-up',
      bodyHtml: '<p>Hi, just following up.</p>',
      recipients: [recipient],
      delaySeconds: 0,
      hourlyLimit: 200,
    });
    const { campaignId } = dataOf<ScheduleResult>(response);
    const row = await waitFor(
      async () => {
        const email = await db.email.findFirstOrThrow({ where: { campaignId } });
        return email.status === 'SENT' || email.status === 'FAILED' ? email : null;
      },
      { what: 'the email to reach a final status' },
    );
    await new Promise((resolve) => setTimeout(resolve, WELL_PAST_ANY_RETRY_MS));
    return { agent, row };
  };

  const shownToUser = async (agent: TestAgent, id: string) =>
    dataOf<Record<string, unknown>>(await agent.get(`/api/emails/${id}`));

  describe('the connection drops after the message was transmitted', () => {
    it('fails the email as AMBIGUOUS_SMTP_OUTCOME after exactly one SMTP transaction', async () => {
      // The server accepts the DATA command, receives the whole message, and
      // closes the connection instead of answering.
      server().at('BODY', 'drop');

      const { agent, row } = await scheduleOne();

      // ── One SMTP transaction, ever ──────────────────────────────────────────────
      expect(server().sessions).toHaveLength(1);
      expect(server().bodiesReceived()).toBe(1);
      expect(server().sessions[0]?.commands.map((line) => line.split(/[ :]/)[0])).toEqual([
        'EHLO',
        'AUTH',
        'MAIL',
        'RCPT',
        'DATA',
      ]);

      // ── The final status ────────────────────────────────────────────────────────
      expect(row).toMatchObject({
        status: 'FAILED',
        attemptCount: 1,
        failureCode: 'AMBIGUOUS_SMTP_OUTCOME',
        messageId: null,
        sentAt: null,
        claimToken: null,
      });
      expect(row.failedAt).toEqual(row.finalizedAt);

      // ── The job is finished for good, after one attempt ─────────────────────────
      const job = await queue.getJob(emailJobId(row.id));
      expect(await job?.getState()).toBe('failed');
      expect(job?.attemptsMade).toBe(1);
      expect(logs.byEvent('EMAIL_RETRY_SCHEDULED')).toEqual([]);
      expect(logs.byEvent('EMAIL_AMBIGUOUS')).toHaveLength(1);

      // ── What the user is shown ──────────────────────────────────────────────────
      expect(await shownToUser(agent, row.id)).toMatchObject({
        status: 'failed',
        failureCode: 'AMBIGUOUS_SMTP_OUTCOME',
        failureReason:
          'The connection was lost after the message was transmitted and before the mail ' +
          'server confirmed it (ECONNECTION). It may or may not have been delivered, so it was not sent again.',
        attemptCount: 1,
        previewUrl: null,
      });
      expect(dataOf(await agent.get('/api/emails/counts'))).toMatchObject({
        scheduled: 0,
        sent: 0,
        failed: 1,
      });
      const failedList = dataOf<{ id: string }[]>(
        await agent.get('/api/emails/sent?status=failed'),
      );
      expect(failedList.map((item) => item.id)).toEqual([row.id]);
    });

    it('does not send a second copy when the server had in fact kept the first', async () => {
      // The case the rule exists for: the server stored the message, and only
      // its confirmation was lost. A retry here would deliver it twice.
      server().at('BODY', 'accept-and-drop', { times: 1 });

      const { row } = await scheduleOne('grace@example.com');

      // The recipient has the message, once.
      expect(server().accepted.map((message) => message.to)).toEqual([['grace@example.com']]);
      expect(server().sessions).toHaveLength(1);
      // And the system says what it knows, which is that it does not know.
      expect(row).toMatchObject({ status: 'FAILED', failureCode: 'AMBIGUOUS_SMTP_OUTCOME' });
    });

    it('treats a server that goes silent after the message the same way', async () => {
      server().at('BODY', 'silent');

      const { row } = await scheduleOne();

      expect(row).toMatchObject({ status: 'FAILED', failureCode: 'AMBIGUOUS_SMTP_OUTCOME' });
      expect(row.failureReason).toContain('(ETIMEDOUT)');
      expect(server().sessions).toHaveLength(1);
      expect(server().bodiesReceived()).toBe(1);
    });
  });

  describe('the connection drops before the message was transmitted', () => {
    it.each([
      ['at the DATA command, one step before the message', 'DATA'],
      ['at RCPT TO', 'RCPT'],
      ['at MAIL FROM', 'MAIL'],
    ] as const)('%s: it is retried and delivered exactly once', async (_name, stage) => {
      // The other side of the line. The server cannot have the message, so
      // trying again is safe, and not trying again would lose the email.
      server().at(stage, 'drop', { times: 1 });

      const { agent, row } = await scheduleOne();

      expect(row).toMatchObject({ status: 'SENT', attemptCount: 2, failureCode: null });
      expect(server().sessions).toHaveLength(2);
      // Two conversations, but the message itself left this system once.
      expect(server().bodiesReceived()).toBe(1);
      expect(server().accepted).toHaveLength(1);
      expect(await shownToUser(agent, row.id)).toMatchObject({ status: 'sent', attemptCount: 2 });
    });
  });

  it('the server answering "no" after the message is not ambiguous: it said it did not keep it', async () => {
    server().at('BODY', '554 5.7.1 Message rejected');

    const { row } = await scheduleOne();

    expect(row).toMatchObject({
      status: 'FAILED',
      failureCode: 'SMTP_PERMANENT',
      failureReason: '554 5.7.1 Message rejected',
    });
  });
});
