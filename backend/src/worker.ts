import { EnvValidationError } from './config/env.js';
import { describeConfig, loadConfig, type Config } from './config/index.js';
import { createDatabase } from './db/client.js';
import { createSecretBox } from './lib/crypto.js';
import { createLogger, type AppLogger } from './lib/logger.js';
import { registerShutdown, shutdownLogger } from './lib/shutdown.js';
import { createEmailRepository } from './modules/emails/email.repository.js';
import { createMailTransport } from './modules/mail/index.js';
import { createSendLimiter } from './modules/rate-limit/limiter.js';
import { createRateLimitEventRepository } from './modules/rate-limit/rate-limit-event.repository.js';
import { createSenderRepository } from './modules/senders/sender.repository.js';
import { smtpPasswordReader } from './modules/senders/smtp-password.js';
import { createSearchClient } from './modules/search/client.js';
import { createSearchIndexer } from './modules/search/indexer.js';
import { createSlackClient } from './modules/slack/client.js';
import { createSlackRepository } from './modules/slack/slack.repository.js';
import { createNotificationsQueue, createRateLimitAlerts } from './queues/notifications.js';
import { createSearchIndexJobs, createSearchIndexQueue } from './queues/search-index.js';
import { createQueueConnection } from './redis/client.js';
import { createEmailProcessor } from './workers/email-send.processor.js';
import { createEmailSendWorker } from './workers/email-send.worker.js';
import { createNotificationProcessor } from './workers/notifications.processor.js';
import { createNotificationsWorker } from './workers/notifications.worker.js';
import { createSearchIndexProcessor } from './workers/search-index.processor.js';
import { createSearchIndexWorker } from './workers/search-index.worker.js';

/**
 * The worker process: takes email jobs from Redis as they come due and sends
 * them. It serves no HTTP. Run as many copies as needed.
 */
async function main(config: Config, logger: AppLogger): Promise<void> {
  const secrets = createSecretBox(config.encryptionKey);
  const transport = createMailTransport(config, {
    readSmtpPassword: smtpPasswordReader(secrets),
  });

  const db = createDatabase({
    ...config.database,
    ...(logger.isLevelEnabled('debug')
      ? {
          onQuery: (query) => {
            logger.debug({ event: 'DB_QUERY', ...query });
          },
        }
      : {}),
  });
  await db.$queryRaw`SELECT 1`;

  const connection = createQueueConnection({
    url: config.redis.url,
    name: 'worker',
    role: 'worker',
    onError: (error) => {
      logger.error({ event: 'REDIS_ERROR', err: error });
    },
  });

  // The limiter's own connection. Like the worker's, it waits for Redis when
  // Redis is away: with no answer from the limiter, nothing is sent.
  const limiterConnection = createQueueConnection({
    url: config.redis.url,
    name: 'worker-limiter',
    role: 'worker',
    onError: (error) => {
      logger.error({ event: 'REDIS_ERROR', err: error });
    },
  });
  const limiter = createSendLimiter({
    redis: limiterConnection,
    windowMs: config.sending.windowMs,
  });

  // Where the email worker says "this sender just reached its limit". Adding
  // a job needs a connection that fails fast, unlike the worker's own.
  const producerConnection = createQueueConnection({
    url: config.redis.url,
    name: 'worker-producer',
    role: 'producer',
    onError: (error) => {
      logger.error({ event: 'REDIS_ERROR', err: error });
    },
  });
  const notificationsQueue = createNotificationsQueue({ connection: producerConnection });
  notificationsQueue.on('error', (error) => {
    logger.error({ event: 'REDIS_ERROR', err: error });
  });

  // Where the email worker says "this email's row changed", for the search index.
  const searchIndexQueue = createSearchIndexQueue({ connection: producerConnection });
  searchIndexQueue.on('error', (error) => {
    logger.error({ event: 'REDIS_ERROR', err: error });
  });

  const emailRepository = createEmailRepository(db);
  const senderRepository = createSenderRepository(db);

  const worker = createEmailSendWorker({
    connection,
    concurrency: config.worker.concurrency,
    lockDurationMs: config.worker.lockDurationMs,
    processor: createEmailProcessor({
      emails: emailRepository,
      transport,
      logger,
      claimStaleAfterMs: config.worker.claimStaleAfterMs,
      limiter,
      sendingLimits: config.sending,
      alerts: createRateLimitAlerts({ queue: notificationsQueue }),
      searchIndex: createSearchIndexJobs({ queue: searchIndexQueue }),
    }),
    logger,
  });

  // The second worker in this process: Slack alerts, from their own queue.
  const notificationsWorker = createNotificationsWorker({
    connection,
    processor: createNotificationProcessor({
      events: createRateLimitEventRepository(db),
      emails: emailRepository,
      released: limiter,
      connections: createSlackRepository(db, secrets),
      senderEmail: async (userId, senderId) =>
        (await senderRepository.find(userId, senderId))?.email ?? null,
      slack: config.slack
        ? createSlackClient(config.slack, { apiBaseUrl: config.slack.apiBaseUrl })
        : null,
      logger,
    }),
    logger,
  });

  // The third worker in this process: copies of emails for the search index.
  // Nothing else here waits on it, and Elasticsearch being down stops only it.
  const searchClient = createSearchClient(config.elasticsearch);
  const searchIndexWorker = createSearchIndexWorker({
    connection,
    processor: createSearchIndexProcessor({
      indexer: createSearchIndexer({
        client: searchClient,
        alias: config.elasticsearch.index,
        emails: emailRepository,
      }),
      logger,
    }),
    logger,
  });

  await Promise.all([
    worker.waitUntilReady(),
    notificationsWorker.waitUntilReady(),
    searchIndexWorker.waitUntilReady(),
  ]);

  // Before anything says "started". Whoever is watching for that line may
  // send a signal the moment they read it, and a signal that arrives before
  // these handlers exist kills the process outright, with no shutdown at all.
  registerShutdown({
    // Longer than the API: a send in progress is allowed to finish.
    timeoutMs: 30_000,
    steps: [
      // Stops taking jobs and waits for the ones in progress, so a clean stop
      // leaves no email half-sent.
      { name: 'worker', run: () => worker.close() },
      // After the email worker: a send that is finishing may still raise an alert.
      { name: 'notifications-worker', run: () => notificationsWorker.close() },
      // After the email worker too: a send that is finishing announces its change.
      {
        name: 'search-index-worker',
        run: async () => {
          await searchIndexWorker.close();
          await searchClient.close();
        },
      },
      {
        name: 'producer-queues',
        run: async () => {
          await notificationsQueue.close();
          await searchIndexQueue.close();
          producerConnection.disconnect();
        },
      },
      { name: 'mail-transport', run: () => transport.close() },
      { name: 'database', run: () => db.$disconnect() },
      {
        name: 'redis',
        run: () => {
          limiterConnection.disconnect();
          connection.disconnect();
          return Promise.resolve();
        },
      },
    ],
    onEvent: shutdownLogger(logger),
  });

  logger.info(
    {
      event: 'WORKER_STARTED',
      concurrency: config.worker.concurrency,
      mailTransport: config.mail.transport,
      redisHost: describeConfig(config).redisHost,
      sending: config.sending,
    },
    'Worker waiting for jobs',
  );
}

function loadConfigOrExit(): Config {
  try {
    return loadConfig();
  } catch (error) {
    if (error instanceof EnvValidationError) {
      process.stderr.write(`${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }
}

const config = loadConfigOrExit();
const logger = createLogger({
  service: 'worker',
  level: config.log.level,
  pretty: config.log.pretty,
});

main(config, logger).catch((error: unknown) => {
  logger.fatal(
    { event: 'WORKER_START_FAILED', err: error },
    error instanceof Error ? error.message : 'Worker failed to start',
  );
  logger.flush();
  process.exit(1);
});
