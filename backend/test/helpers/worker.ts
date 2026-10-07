import { afterEach } from 'vitest';
import type { Database } from '../../src/db/client.js';
import type { AppLogger } from '../../src/lib/logger.js';
import {
  createEmailRepository,
  type EmailRepository,
} from '../../src/modules/emails/email.repository.js';
import type { MailTransport } from '../../src/modules/mail/transport.js';
import { createQueueConnection } from '../../src/redis/client.js';
import { createEmailProcessor } from '../../src/workers/email-send.processor.js';
import {
  createEmailSendWorker,
  type EmailSendWorker,
} from '../../src/workers/email-send.worker.js';
import { testRedisUrl } from './env.js';

/**
 * Starts real workers on the test queue, with the real processor. Every worker
 * a test starts is closed when that test ends.
 */
export function useTestWorkers(deps: { db: Database; logger: AppLogger }): {
  start: (options: {
    transport: MailTransport;
    concurrency?: number;
    /** Replaces the email repository, to make its writes fail on purpose. */
    emails?: EmailRepository;
    /** How soon a dead worker's job is given to another. Short, in tests about that. */
    lockDurationMs?: number;
    /** How old a claim must be before it counts as abandoned. Short, in tests about that. */
    claimStaleAfterMs?: number;
  }) => Promise<EmailSendWorker>;
} {
  const running: { worker: EmailSendWorker; disconnect: () => void }[] = [];

  afterEach(async () => {
    await Promise.all(
      running.splice(0).map(async ({ worker, disconnect }) => {
        await worker.close();
        disconnect();
      }),
    );
  });

  return {
    async start({ transport, concurrency = 5, emails, lockDurationMs, claimStaleAfterMs }) {
      const connection = createQueueConnection({
        url: testRedisUrl(),
        name: 'test-worker',
        role: 'worker',
        onError: () => {},
      });
      const worker = createEmailSendWorker({
        connection,
        concurrency,
        lockDurationMs: lockDurationMs ?? 30_000,
        logger: deps.logger,
        processor: createEmailProcessor({
          emails: emails ?? createEmailRepository(deps.db),
          transport,
          claimStaleAfterMs: claimStaleAfterMs ?? 70_000,
          sleep: () => Promise.resolve(),
          logger: deps.logger,
        }),
      });
      running.push({ worker, disconnect: () => connection.disconnect() });
      await worker.waitUntilReady();
      return worker;
    },
  };
}
