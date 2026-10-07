import { afterEach } from 'vitest';
import type { Config } from '../../src/config/index.js';
import type { Database } from '../../src/db/client.js';
import { createSecretBox } from '../../src/lib/crypto.js';
import type { AppLogger } from '../../src/lib/logger.js';
import {
  createEmailRepository,
  type EmailRepository,
} from '../../src/modules/emails/email.repository.js';
import type { MailTransport } from '../../src/modules/mail/transport.js';
import { createSendLimiter, type SendLimiter } from '../../src/modules/rate-limit/limiter.js';
import { createRateLimitEventRepository } from '../../src/modules/rate-limit/rate-limit-event.repository.js';
import { createSenderRepository } from '../../src/modules/senders/sender.repository.js';
import type { SearchClient } from '../../src/modules/search/client.js';
import { createSearchIndexer } from '../../src/modules/search/indexer.js';
import type { SlackClient } from '../../src/modules/slack/client.js';
import { createSlackRepository } from '../../src/modules/slack/slack.repository.js';
import type { RateLimitAlerts } from '../../src/queues/notifications.js';
import { noSearchIndexJobs, type SearchIndexJobs } from '../../src/queues/search-index.js';
import { createQueueConnection } from '../../src/redis/client.js';
import { createEmailProcessor } from '../../src/workers/email-send.processor.js';
import {
  createEmailSendWorker,
  type EmailSendWorker,
} from '../../src/workers/email-send.worker.js';
import { createNotificationProcessor } from '../../src/workers/notifications.processor.js';
import {
  createNotificationsWorker,
  type NotificationsWorker,
} from '../../src/workers/notifications.worker.js';
import { createSearchIndexProcessor } from '../../src/workers/search-index.processor.js';
import {
  createSearchIndexWorker,
  type SearchIndexWorker,
} from '../../src/workers/search-index.worker.js';
import { testRedisUrl } from './env.js';
import { noLimit } from './limiter.js';

/**
 * Starts real notification workers on the test Redis, with the real
 * processor. Every worker a test starts is closed when that test ends.
 */
export function useTestNotificationWorkers(deps: {
  db: Database;
  config: Config;
  logger: AppLogger;
}): {
  start: (options: { slack: SlackClient | null }) => Promise<NotificationsWorker>;
} {
  const running: { worker: NotificationsWorker; disconnect: () => void }[] = [];

  afterEach(async () => {
    await Promise.all(
      running.splice(0).map(async ({ worker, disconnect }) => {
        await worker.close();
        disconnect();
      }),
    );
  });

  return {
    async start({ slack }) {
      const connection = createQueueConnection({
        url: testRedisUrl(),
        name: 'test-notifications-worker',
        role: 'worker',
        onError: () => {},
      });
      const senders = createSenderRepository(deps.db);
      const reads = createQueueConnection({
        url: testRedisUrl(),
        name: 'test-notifications-reads',
        role: 'producer',
        onError: () => {},
      });
      const worker = createNotificationsWorker({
        connection,
        logger: deps.logger,
        processor: createNotificationProcessor({
          events: createRateLimitEventRepository(deps.db),
          emails: createEmailRepository(deps.db),
          released: createSendLimiter({ redis: reads, windowMs: deps.config.sending.windowMs }),
          connections: createSlackRepository(deps.db, createSecretBox(deps.config.encryptionKey)),
          senderEmail: async (userId, senderId) =>
            (await senders.find(userId, senderId))?.email ?? null,
          slack,
          logger: deps.logger,
        }),
      });
      running.push({
        worker,
        disconnect: () => {
          connection.disconnect();
          reads.disconnect();
        },
      });
      await worker.waitUntilReady();
      return worker;
    },
  };
}

/**
 * Starts real search-index workers on the test queue, with the real processor
 * and indexer. Every worker a test starts is closed when that test ends.
 */
export function useTestSearchIndexWorkers(deps: { db: Database; logger: AppLogger }): {
  start: (options: {
    client: SearchClient;
    alias: string;
    pageSize?: number;
  }) => Promise<SearchIndexWorker>;
} {
  const running: { worker: SearchIndexWorker; disconnect: () => void }[] = [];

  afterEach(async () => {
    await Promise.all(
      running.splice(0).map(async ({ worker, disconnect }) => {
        await worker.close();
        disconnect();
      }),
    );
  });

  return {
    async start({ client, alias, pageSize }) {
      const connection = createQueueConnection({
        url: testRedisUrl(),
        name: 'test-search-index-worker',
        role: 'worker',
        onError: () => {},
      });
      const worker = createSearchIndexWorker({
        connection,
        logger: deps.logger,
        processor: createSearchIndexProcessor({
          indexer: createSearchIndexer({
            client,
            alias,
            emails: createEmailRepository(deps.db),
            ...(pageSize === undefined ? {} : { pageSize }),
          }),
          logger: deps.logger,
        }),
      });
      running.push({ worker, disconnect: () => connection.disconnect() });
      await worker.waitUntilReady();
      return worker;
    },
  };
}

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
    /** How soon a job tries again after the database or limiter did not answer. */
    postponeMs?: number;
    /** The real limiter, in tests about pacing. Without it nothing is held back. */
    limiter?: SendLimiter;
    /** The system's sending bounds. Defaults to "no gap, effectively no limit". */
    sendingLimits?: { maxPerWindow: number; minDelayMs: number };
    /** Where "limit reached" goes. Without it, nowhere. */
    alerts?: RateLimitAlerts;
    /** Where "this email changed" goes, for the search index. Without it, nowhere. */
    searchIndex?: SearchIndexJobs;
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
    async start({
      transport,
      concurrency = 5,
      emails,
      lockDurationMs,
      claimStaleAfterMs,
      limiter,
      sendingLimits,
      postponeMs,
      alerts,
      searchIndex,
    }) {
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
          limiter: limiter ?? noLimit(),
          ...(postponeMs === undefined ? {} : { postponeMs }),
          sendingLimits: sendingLimits ?? { maxPerWindow: 100_000, minDelayMs: 0 },
          alerts: alerts ?? { limitReached: () => Promise.resolve() },
          searchIndex: searchIndex ?? noSearchIndexJobs,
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
