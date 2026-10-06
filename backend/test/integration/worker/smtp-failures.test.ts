import { createServer } from 'node:net';
import { beforeEach, describe, expect, it } from 'vitest';
import { createEmailRepository } from '../../../src/modules/emails/email.repository.js';
import { createEmailEnqueuer } from '../../../src/queues/enqueue.js';
import { emailJobId } from '../../../src/queues/names.js';
import { testConfig } from '../../helpers/config.js';
import { useTestDatabase } from '../../helpers/db.js';
import { createCampaign, createEmail } from '../../helpers/factories.js';
import { captureLogs } from '../../helpers/logs.js';
import { useTestQueue, waitFor } from '../../helpers/queue.js';
import { useTestRedis } from '../../helpers/redis.js';
import { createLocalSmtpSender, localSmtpTransport } from '../../helpers/smtp-sender.js';
import { TEST_SMTP_CREDENTIALS, useSmtpServer } from '../../helpers/smtp-server.js';
import { useTestWorkers } from '../../helpers/worker.js';

/**
 * Each class of SMTP failure, made to happen for real, and followed all the
 * way to what the user sees: the email's final status, how many times the
 * mail server was contacted, and whether the message could have gone out twice.
 *
 * Real queue, real worker, real SMTP transport, real TCP. The mail server is
 * the local scripted one, because only a server under the test's control can
 * be made to fail at a chosen point.
 */

const ATTEMPTS = 3;
/** Long enough for a retry to have happened if one were going to (backoff is 40 ms, then 80 ms). */
const WELL_PAST_ANY_RETRY_MS = 500;

describe('SMTP failures, end to end', () => {
  const db = useTestDatabase();
  useTestRedis();
  const { queue } = useTestQueue({ attempts: ATTEMPTS, backoffMs: 40 });
  const logs = captureLogs();
  const config = testConfig();
  const emails = createEmailRepository(db);
  const enqueuer = createEmailEnqueuer({ queue, emails });
  const workers = useTestWorkers({ db, logger: logs.logger });
  const server = useSmtpServer();

  beforeEach(() => {
    logs.clear();
  });

  const startWorker = (concurrency = 5) =>
    workers.start({
      concurrency,
      transport: localSmtpTransport(config, {
        timeouts: { connectionMs: 400, greetingMs: 250, socketMs: 250 },
      }),
    });

  /** A due email from a sender whose mailbox is on the local server, with its queue job. */
  const dueEmail = async (senderOverrides: Parameters<typeof createLocalSmtpSender>[3] = {}) => {
    const sender = await createLocalSmtpSender(db, config, server(), senderOverrides);
    const campaign = await createCampaign(db, { senderId: sender.id });
    const email = await createEmail(db, {
      campaignId: campaign.id,
      scheduledAt: new Date(Date.now() - 1000),
    });
    await enqueuer.enqueuePending();
    return email;
  };

  const finished = (id: string) =>
    waitFor(
      async () => {
        const current = await db.email.findUniqueOrThrow({ where: { id } });
        return current.status === 'SENT' || current.status === 'FAILED' ? current : null;
      },
      { timeoutMs: 8000, what: 'the email to reach a final status' },
    );
  const jobState = (id: string) => queue.getJobState(emailJobId(id));
  const settle = () => new Promise((resolve) => setTimeout(resolve, WELL_PAST_ANY_RETRY_MS));

  describe('transient: the server said "not now", or was never reached', () => {
    it.each([
      ['RCPT', '450 4.2.1 Mailbox busy, try again later'],
      ['MAIL', '451 4.3.0 Temporary local problem'],
      ['AUTH', '454 4.7.0 Temporary authentication failure'],
      ['greeting', '421 4.3.2 Service not available'],
    ] as const)('a %s answered "%s" is retried, and the retry delivers', async (stage, reply) => {
      server().at(stage, reply, { times: 1 });
      await startWorker();

      const email = await dueEmail();
      const final = await finished(email.id);

      expect(final).toMatchObject({ status: 'SENT', attemptCount: 2, failureReason: null });
      expect(server().sessions).toHaveLength(2);
      expect(server().accepted).toHaveLength(1);
      expect(logs.byEvent('EMAIL_RETRY_SCHEDULED')).toMatchObject([{ reason: reply, attempt: 1 }]);
      await waitFor(async () => (await jobState(email.id)) === 'completed');
    });

    it('a connection that drops before the message is sent is retried, and delivers once', async () => {
      server().at('MAIL', 'drop', { times: 1 });
      await startWorker();

      const email = await dueEmail();
      const final = await finished(email.id);

      expect(final).toMatchObject({ status: 'SENT', attemptCount: 2 });
      expect(server().bodiesReceived()).toBe(1);
      expect(logs.byEvent('EMAIL_RETRY_SCHEDULED')[0]?.reason).toBe(
        'The connection to the mail server was lost before the message was sent (ECONNECTION).',
      );
    });

    it('a server that never greets is given up on quickly and retried', async () => {
      server().at('greeting', 'silent', { times: 1 });
      await startWorker();

      const email = await dueEmail();
      const final = await finished(email.id);

      expect(final).toMatchObject({ status: 'SENT', attemptCount: 2 });
      expect(logs.byEvent('EMAIL_RETRY_SCHEDULED')[0]?.reason).toBe(
        'Could not connect to the mail server (ETIMEDOUT).',
      );
    });

    it('a 4xx answer to the message itself is retried: the server said it did not take it', async () => {
      server().at('BODY', '451 4.3.0 Temporary failure, try again', { times: 1 });
      await startWorker();

      const email = await dueEmail();
      const final = await finished(email.id);

      expect(final).toMatchObject({ status: 'SENT', attemptCount: 2 });
      // Transmitted twice, accepted once: the first was explicitly turned down.
      expect(server().bodiesReceived()).toBe(2);
      expect(server().accepted).toHaveLength(1);
    });

    it('is given up after the allowed attempts, with the last reason kept', async () => {
      server().at('RCPT', '450 4.2.1 Mailbox busy');
      await startWorker();

      const email = await dueEmail();
      const final = await finished(email.id);

      expect(final).toMatchObject({
        status: 'FAILED',
        attemptCount: ATTEMPTS,
        failureCode: 'ATTEMPTS_EXHAUSTED',
        failureReason: `450 4.2.1 Mailbox busy (after ${ATTEMPTS} attempts)`,
      });
      expect(final.failedAt).toEqual(final.finalizedAt);
      expect(server().sessions).toHaveLength(ATTEMPTS);
      expect(server().bodiesReceived()).toBe(0);
      await waitFor(async () => (await jobState(email.id)) === 'failed');
    });

    it('an unreachable server is retried, then given up on', async () => {
      // A port nothing listens on.
      const probe = createServer();
      await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
      const port = (probe.address() as { port: number }).port;
      await new Promise((resolve) => probe.close(resolve));
      await startWorker();

      const email = await dueEmail({ smtpPort: port });
      const final = await finished(email.id);

      expect(final).toMatchObject({
        status: 'FAILED',
        attemptCount: ATTEMPTS,
        failureCode: 'ATTEMPTS_EXHAUSTED',
        failureReason: `Could not connect to the mail server (ESOCKET). (after ${ATTEMPTS} attempts)`,
      });
      expect(logs.byEvent('EMAIL_RETRY_SCHEDULED')).toHaveLength(ATTEMPTS - 1);
    });
  });

  describe('permanent: the server said "no"', () => {
    it.each([
      ['RCPT', '550 5.1.1 No such user here', 0],
      ['MAIL', '550 5.7.1 Sender address rejected', 0],
      ['DATA', '554 5.5.1 No valid recipients', 0],
      ['BODY', '554 5.7.1 Message rejected as spam', 1],
      ['greeting', '554 5.3.2 No SMTP service here', 0],
    ] as const)(
      'a %s answered "%s" fails the email at once, with no retry',
      async (stage, reply, bodies) => {
        server().at(stage, reply);
        await startWorker();

        const email = await dueEmail();
        const final = await finished(email.id);
        await settle();

        expect(final).toMatchObject({
          status: 'FAILED',
          attemptCount: 1,
          failureCode: 'SMTP_PERMANENT',
          failureReason: reply,
          messageId: null,
        });
        expect(server().sessions).toHaveLength(1);
        expect(server().bodiesReceived()).toBe(bodies);
        expect(server().accepted).toHaveLength(0);
        expect(logs.byEvent('EMAIL_RETRY_SCHEDULED')).toEqual([]);
        expect(await jobState(email.id)).toBe('failed');
      },
    );

    it('a rejected password fails the email at once, and the password is in no log', async () => {
      server().credentials = { ...TEST_SMTP_CREDENTIALS, pass: 'the-server-changed-it' };
      await startWorker();

      const email = await dueEmail();
      const final = await finished(email.id);
      await settle();

      expect(final).toMatchObject({
        status: 'FAILED',
        attemptCount: 1,
        failureCode: 'SMTP_PERMANENT',
        failureReason: '535 5.7.8 Authentication credentials invalid',
      });
      expect(server().sessions).toHaveLength(1);
      // The conversation stopped at the login: nothing about the message was said.
      expect(server().sessions[0]?.commands.some((line) => line.startsWith('MAIL'))).toBe(false);
      expect(logs.raw()).not.toContain(TEST_SMTP_CREDENTIALS.pass);
    });
  });

  describe('ambiguous: the message was transmitted and the answer never came', () => {
    it.each([
      ['drops the connection', 'drop', 'ECONNECTION'],
      ['goes silent', 'silent', 'ETIMEDOUT'],
    ] as const)(
      'when the server %s after the message, the email fails and is never sent again',
      async (_name, behavior, code) => {
        server().at('BODY', behavior);
        await startWorker();

        const email = await dueEmail();
        const final = await finished(email.id);
        await settle();

        expect(final).toMatchObject({
          status: 'FAILED',
          attemptCount: 1,
          failureCode: 'AMBIGUOUS_SMTP_OUTCOME',
          failureReason:
            'The connection was lost after the message was transmitted and before the mail ' +
            `server confirmed it (${code}). It may or may not have been delivered, so it was not sent again.`,
        });
        // Exactly one SMTP transaction, ever.
        expect(server().sessions).toHaveLength(1);
        expect(server().bodiesReceived()).toBe(1);
        expect(logs.byEvent('EMAIL_RETRY_SCHEDULED')).toEqual([]);
        expect(logs.byEvent('EMAIL_AMBIGUOUS')).toHaveLength(1);
        expect(await jobState(email.id)).toBe('failed');
      },
    );

    it('holds for many emails at once: each is transmitted exactly once', async () => {
      server().at('BODY', 'drop');
      await startWorker(10);

      const sent = await Promise.all(Array.from({ length: 20 }, () => dueEmail()));
      const finals = await Promise.all(sent.map((email) => finished(email.id)));
      await settle();

      expect(new Set(finals.map((row) => row.failureCode))).toEqual(
        new Set(['AMBIGUOUS_SMTP_OUTCOME']),
      );
      expect(server().bodiesReceived()).toBe(20);
      expect(server().sessions).toHaveLength(20);
    });

    it('does not stop later emails: the next one is sent normally', async () => {
      server().at('BODY', 'drop', { times: 1 });
      await startWorker(1);

      const first = await dueEmail();
      const lost = await finished(first.id);
      const second = await dueEmail();
      const delivered = await finished(second.id);

      expect(lost.failureCode).toBe('AMBIGUOUS_SMTP_OUTCOME');
      expect(delivered.status).toBe('SENT');
    });
  });

  it('a mix of outcomes in one run: every email ends in exactly the state its failure calls for', async () => {
    // One sender per behavior would need one server each; instead the script
    // changes between emails, with one worker slot so they run in order.
    await startWorker(1);
    const outcomes: [string, string, string | null][] = [];
    const run = async (
      stage: Parameters<ReturnType<typeof server>['at']>[0] | null,
      how: string,
    ) => {
      server().reset();
      if (stage) server().at(stage, how);
      const email = await dueEmail();
      const final = await finished(email.id);
      outcomes.push([how, final.status, final.failureCode]);
    };

    await run(null, 'ok');
    await run('RCPT', '550 5.1.1 No such user');
    await run('BODY', 'drop');
    await run('RCPT', '450 4.2.1 Busy');
    await run(null, 'ok');

    expect(outcomes).toEqual([
      ['ok', 'SENT', null],
      ['550 5.1.1 No such user', 'FAILED', 'SMTP_PERMANENT'],
      ['drop', 'FAILED', 'AMBIGUOUS_SMTP_OUTCOME'],
      ['450 4.2.1 Busy', 'FAILED', 'ATTEMPTS_EXHAUSTED'],
      ['ok', 'SENT', null],
    ]);
  });
});
