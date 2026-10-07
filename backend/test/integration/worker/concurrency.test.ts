import { describe, expect, it } from 'vitest';
import { createEmailRepository } from '../../../src/modules/emails/email.repository.js';
import { createEmailEnqueuer } from '../../../src/queues/enqueue.js';
import { testConfig, testEnv } from '../../helpers/config.js';
import { useTestDatabase } from '../../helpers/db.js';
import { createCampaign, createEmail } from '../../helpers/factories.js';
import { captureLogs } from '../../helpers/logs.js';
import { useProcesses } from '../../helpers/process.js';
import { useTestQueue, waitFor } from '../../helpers/queue.js';
import { useTestRedis } from '../../helpers/redis.js';
import { createLocalSmtpSender } from '../../helpers/smtp-sender.js';
import { NORMAL_REPLY, useSmtpServer } from '../../helpers/smtp-server.js';
import { recordingTransport } from '../../helpers/transport.js';
import { useTestWorkers } from '../../helpers/worker.js';

/**
 * WORKER_CONCURRENCY is how many emails one worker process sends at the same
 * time. Nothing in the code fixes that number; these tests show that the
 * configured value is what happens, no more and no less.
 */
describe('worker concurrency', () => {
  const db = useTestDatabase();
  useTestRedis();
  const { queue } = useTestQueue();
  const logs = captureLogs();
  const enqueuer = createEmailEnqueuer({ queue, emails: createEmailRepository(db) });
  const workers = useTestWorkers({ db, logger: logs.logger });

  /** Due emails, each from its own sender, so that nothing but concurrency holds them back. */
  const dueEmails = async (count: number) => {
    for (let i = 0; i < count; i += 1) {
      await createEmail(db, { scheduledAt: new Date(Date.now() - 1000) });
    }
    await enqueuer.enqueuePending();
  };

  it.each([1, 2, 5])(
    'a worker created with concurrency %i sends exactly that many at a time',
    async (concurrency) => {
      const transport = recordingTransport();
      // Each send takes long enough for every free slot to fill.
      transport.setDelay(150);
      await dueEmails(concurrency * 3 + 1);

      await workers.start({ transport, concurrency });
      await waitFor(
        async () => (await db.email.count({ where: { status: 'SENT' } })) === concurrency * 3 + 1,
        { what: 'every email to be sent' },
      );

      // Never more than configured, and it does reach the configured number.
      expect(transport.peakConcurrency()).toBe(concurrency);
      expect(transport.sends).toHaveLength(concurrency * 3 + 1);
    },
  );

  it('two workers each bring their own: the total is the sum', async () => {
    const transport = recordingTransport();
    transport.setDelay(200);
    await dueEmails(16);

    await workers.start({ transport, concurrency: 2 });
    await workers.start({ transport, concurrency: 3 });
    await waitFor(async () => (await db.email.count({ where: { status: 'SENT' } })) === 16);

    expect(transport.peakConcurrency()).toBe(5);
  });

  describe('the worker process', () => {
    const server = useSmtpServer({ tls: true });
    const processes = useProcesses();
    const config = testConfig();

    it.each([1, 3])(
      'started with WORKER_CONCURRENCY=%i holds that many SMTP conversations at once',
      async (concurrency) => {
        // Every conversation is held open for a while, so they pile up to the limit.
        server().at('BODY', NORMAL_REPLY.BODY, { delayMs: 300 });
        for (let i = 0; i < concurrency * 3; i += 1) {
          // One sender per email, with no gap asked for, so that only concurrency limits the pace.
          const sender = await createLocalSmtpSender(db, config, server(), {
            email: `sender-${i}@test.local`,
          });
          const campaign = await createCampaign(db, { senderId: sender.id, delayMs: 0 });
          await createEmail(db, {
            campaignId: campaign.id,
            scheduledAt: new Date(Date.now() - 1000),
          });
        }
        await enqueuer.enqueuePending();

        const worker = processes.start(
          'src/worker.ts',
          testEnv({
            LOG_LEVEL: 'info',
            MAIL_TRANSPORT: 'smtp',
            MIN_SEND_DELAY_MS: '0',
            NODE_EXTRA_CA_CERTS: server().caFile ?? '',
            WORKER_CONCURRENCY: String(concurrency),
          }),
        );
        await worker.waitForOutput('WORKER_STARTED');
        await waitFor(
          async () => (await db.email.count({ where: { status: 'SENT' } })) === concurrency * 3,
          { timeoutMs: 20_000, what: 'every email to be sent' },
        );

        expect(worker.output()).toContain(`"event":"WORKER_STARTED","concurrency":${concurrency},`);
        expect(server().peakConnections()).toBe(concurrency);
        expect(server().accepted).toHaveLength(concurrency * 3);
      },
      40_000,
    );
  });
});
