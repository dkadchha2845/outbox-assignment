import { describe, expect, it } from 'vitest';
import { createEmailRepository } from '../../src/modules/emails/email.repository.js';
import { createEmailEnqueuer } from '../../src/queues/enqueue.js';
import { emailJobId } from '../../src/queues/names.js';
import { testConfig, testEnv } from '../helpers/config.js';
import { useTestDatabase } from '../helpers/db.js';
import { createCampaign, createEmail } from '../helpers/factories.js';
import { kill, loggedEvents, useProcesses, type RunningProcess } from '../helpers/process.js';
import { useTestQueue, waitFor } from '../helpers/queue.js';
import { useTestRedis } from '../helpers/redis.js';
import { createLocalSmtpSender } from '../helpers/smtp-sender.js';
import { NORMAL_REPLY, useSmtpServer } from '../helpers/smtp-server.js';

/**
 * What happens to an email when the worker sending it dies, or is asked to stop.
 *
 * The worker is the real entry point, `src/worker.ts`, as its own process,
 * configured as in production except for two time limits that are shortened so
 * that the test does not take minutes. It talks to a local mail server over
 * TLS. The server is what makes the timing exact: it can hold a conversation
 * open at a chosen point, and it knows the moment a message body has arrived.
 * The worker is killed at that moment, with SIGKILL.
 *
 * The rule under test (docs/QUEUE_DESIGN.md, sections 7 and 8): if a worker
 * dies after it has claimed an email, nobody can know whether the message was
 * delivered, so the email is marked failed and is never sent again.
 */

/** A dead worker's jobs are handed on after about this long. */
const LOCK_MS = 1000;
/** One SMTP conversation may take this long. A claim is abandoned ten seconds after that. */
const SEND_TIMEOUT_MS = 2000;

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('a worker that dies, or is stopped, while sending', () => {
  const db = useTestDatabase();
  useTestRedis();
  const { queue } = useTestQueue();
  const server = useSmtpServer({ tls: true });
  const processes = useProcesses();
  const config = testConfig();
  const enqueuer = createEmailEnqueuer({ queue, emails: createEmailRepository(db) });

  const startWorker = async (env: Record<string, string> = {}): Promise<RunningProcess> => {
    const worker = processes.start(
      'src/worker.ts',
      testEnv({
        LOG_LEVEL: 'info',
        MAIL_TRANSPORT: 'smtp',
        MIN_SEND_DELAY_MS: '0',
        NODE_EXTRA_CA_CERTS: server().caFile ?? '',
        WORKER_LOCK_DURATION_MS: String(LOCK_MS),
        SMTP_SEND_TIMEOUT_MS: String(SEND_TIMEOUT_MS),
        ...env,
      }),
    );
    await worker.waitForOutput('WORKER_STARTED');
    return worker;
  };

  /** Due emails from one sender on the local mail server, each with its queue job. */
  const dueEmails = async (count: number) => {
    const sender = await createLocalSmtpSender(db, config, server());
    // No gap between this sender's emails: these tests are about crashes, and
    // need several sends in flight at once.
    const campaign = await createCampaign(db, { senderId: sender.id, delayMs: 0 });
    const created = [];
    for (let sequence = 0; sequence < count; sequence += 1) {
      created.push(
        await createEmail(db, {
          campaignId: campaign.id,
          sequence,
          recipient: `lead-${sequence}@example.com`,
          scheduledAt: new Date(Date.now() - 1000),
        }),
      );
    }
    await enqueuer.enqueuePending();
    return created;
  };

  const settled = (count: number) =>
    waitFor(
      async () => {
        const rows = await db.email.findMany({ orderBy: { sequence: 'asc' } });
        return rows.filter((row) => row.status === 'SENT' || row.status === 'FAILED').length ===
          count
          ? rows
          : null;
      },
      { timeoutMs: 40_000, intervalMs: 100, what: `${count} emails to reach a final status` },
    );

  /** How many SMTP conversations named each recipient, accepted or not. */
  const conversationsPerRecipient = () => {
    const counts: Record<string, number> = {};
    for (const session of server().sessions) {
      for (const line of session.commands) {
        const recipient = /^RCPT TO:<([^>]+)>/i.exec(line)?.[1];
        if (recipient) counts[recipient] = (counts[recipient] ?? 0) + 1;
      }
    }
    return counts;
  };

  it('killed mid-send: the email is marked failed as ambiguous and is never sent again', async () => {
    // The server takes the whole message and then says nothing.
    server().at('BODY', 'silent');
    const [email] = await dueEmails(1);
    if (!email) throw new Error('no email was created');

    const first = await startWorker();
    await waitFor(() => server().bodiesReceived() === 1, {
      what: 'the message to reach the server',
    });
    // The worker has claimed the email and transmitted it. Now it dies.
    expect(await kill(first)).toBe('SIGKILL');
    expect(await db.email.findUniqueOrThrow({ where: { id: email.id } })).toMatchObject({
      status: 'PROCESSING',
      attemptCount: 1,
    });

    // From here on the server would accept the message. A resend would land.
    server().at('BODY', NORMAL_REPLY.BODY);
    const second = await startWorker();
    const [final] = await settled(1);

    expect(final).toMatchObject({
      status: 'FAILED',
      attemptCount: 1,
      claimToken: null,
      failureCode: 'AMBIGUOUS_SMTP_OUTCOME',
      failureReason:
        'The worker sending this email stopped before recording the result. ' +
        'It may or may not have been delivered, so it was not sent again.',
    });
    // Not before the claim was old enough for its owner to be certainly gone.
    const claimedAt = final?.processingStartedAt?.getTime() ?? 0;
    expect((final?.failedAt?.getTime() ?? 0) - claimedAt).toBeGreaterThanOrEqual(
      SEND_TIMEOUT_MS + 10_000,
    );

    await sleep(1500);
    // One conversation, ever. The second worker never contacted the server.
    expect(server().sessions).toHaveLength(1);
    expect(server().bodiesReceived()).toBe(1);
    expect(server().accepted).toHaveLength(0);
    expect(loggedEvents(first, 'EMAIL_SENT')).toEqual([]);
    expect(loggedEvents(second, 'EMAIL_SENT')).toEqual([]);
    expect(loggedEvents(second, 'EMAIL_AMBIGUOUS')).toMatchObject([
      { emailId: email.id, reason: 'abandoned_claim' },
    ]);
    // The second worker waited for the claim to age before deciding.
    expect(
      loggedEvents(second, 'EMAIL_CLAIM_SKIPPED').some(
        (line) => line.reason === 'claimed_by_another_attempt',
      ),
    ).toBe(true);
    expect(await queue.getJobState(emailJobId(email.id))).toBe('failed');
    expect(await db.email.count({ where: { status: 'PROCESSING' } })).toBe(0);
  }, 60_000);

  it('killed mid-campaign: emails in flight are flagged, the rest are sent once, none twice, none lost', async () => {
    // Five messages are taken and left unanswered; after that the server behaves.
    server().at('BODY', 'silent', { times: 5 });
    const emails = await dueEmails(12);

    const first = await startWorker({ WORKER_CONCURRENCY: '5' });
    // All five of the worker's slots are now mid-send, each with its email claimed.
    await waitFor(() => server().bodiesReceived() === 5, { what: 'five messages in flight' });
    await kill(first);
    expect(await db.email.count({ where: { status: 'PROCESSING' } })).toBe(5);
    expect(await db.email.count({ where: { status: 'SCHEDULED' } })).toBe(7);

    const second = await startWorker({ WORKER_CONCURRENCY: '5' });
    const rows = await settled(12);
    await sleep(1500);

    const sent = rows.filter((row) => row.status === 'SENT');
    const failed = rows.filter((row) => row.status === 'FAILED');
    // The seven the dead worker never claimed: sent, by the second worker.
    expect(sent).toHaveLength(7);
    expect(sent.every((row) => row.attemptCount === 1)).toBe(true);
    expect(loggedEvents(second, 'EMAIL_SENT')).toHaveLength(7);
    // The five it had claimed: failed, with the reason, and not sent again.
    expect(failed).toHaveLength(5);
    expect(new Set(failed.map((row) => row.failureCode))).toEqual(
      new Set(['AMBIGUOUS_SMTP_OUTCOME']),
    );

    // None twice: every recipient appears in exactly one SMTP conversation.
    expect(conversationsPerRecipient()).toEqual(
      Object.fromEntries(emails.map((email) => [email.recipient, 1])),
    );
    expect(server().bodiesReceived()).toBe(12);
    expect(
      server()
        .accepted.map((message) => message.to[0])
        .sort(),
    ).toEqual(sent.map((row) => row.recipient).sort());
    // None lost: nothing is left waiting or half-done.
    expect(await db.email.count({ where: { status: { in: ['SCHEDULED', 'PROCESSING'] } } })).toBe(
      0,
    );
  }, 90_000);

  it('asked to stop mid-send: it finishes the send, records it, and leaves nothing in PROCESSING', async () => {
    // The server answers the message, but only after a second and a half.
    server().at('BODY', NORMAL_REPLY.BODY, { delayMs: 1500 });
    const [email] = await dueEmails(1);
    if (!email) throw new Error('no email was created');

    const worker = await startWorker({ SMTP_SEND_TIMEOUT_MS: '10000' });
    await waitFor(() => server().bodiesReceived() === 1, {
      what: 'the message to reach the server',
    });
    expect((await db.email.findUniqueOrThrow({ where: { id: email.id } })).status).toBe(
      'PROCESSING',
    );

    // SIGTERM, as a deploy or `docker stop` sends. Not a kill.
    expect(await kill(worker, 'SIGTERM')).toBe(0);

    expect(await db.email.findUniqueOrThrow({ where: { id: email.id } })).toMatchObject({
      status: 'SENT',
      attemptCount: 1,
      claimToken: null,
    });
    expect(await db.email.count({ where: { status: 'PROCESSING' } })).toBe(0);
    expect(server().accepted).toHaveLength(1);
    const output = worker.output();
    expect(output).not.toContain('SHUTDOWN_STEP_FAILED');
    expect(output.indexOf('"event":"SHUTDOWN_STARTED"')).toBeLessThan(
      output.indexOf('"event":"EMAIL_SENT"'),
    );
    expect(output.indexOf('"event":"EMAIL_SENT"')).toBeLessThan(
      output.indexOf('"event":"SHUTDOWN_COMPLETED"'),
    );
    expect(await queue.getJobState(emailJobId(email.id))).toBe('completed');
  }, 60_000);

  it('asked to stop with several sends in flight and more waiting: finishes those, takes no new ones', async () => {
    server().at('BODY', NORMAL_REPLY.BODY, { delayMs: 1200 });
    await dueEmails(9);

    const worker = await startWorker({ WORKER_CONCURRENCY: '3', SMTP_SEND_TIMEOUT_MS: '10000' });
    await waitFor(() => server().bodiesReceived() === 3, { what: 'three messages in flight' });

    expect(await kill(worker, 'SIGTERM')).toBe(0);

    // The three in flight were completed; the six waiting were not started.
    expect(await db.email.count({ where: { status: 'SENT' } })).toBe(3);
    expect(await db.email.count({ where: { status: 'SCHEDULED' } })).toBe(6);
    expect(await db.email.count({ where: { status: 'PROCESSING' } })).toBe(0);
    expect(server().bodiesReceived()).toBe(3);

    // And the next worker sends the rest, once each.
    server().at('BODY', NORMAL_REPLY.BODY);
    await startWorker();
    await settled(9);
    expect(await db.email.count({ where: { status: 'SENT' } })).toBe(9);
    expect(Object.values(conversationsPerRecipient())).toEqual(Array(9).fill(1));
  }, 60_000);
});
