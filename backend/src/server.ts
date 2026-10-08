import { EnvValidationError } from './config/env.js';
import { describeConfig, loadApiConfig, type Config } from './config/index.js';
import { createDatabase } from './db/client.js';
import { createApp } from './http/app.js';
import { createLogger, type AppLogger } from './lib/logger.js';
import { closeHttpServer, registerShutdown, shutdownLogger } from './lib/shutdown.js';
import { createEmailRepository } from './modules/emails/email.repository.js';
import { createSearchClient, describeSearchError } from './modules/search/client.js';
import { ensureIndex } from './modules/search/index-definition.js';
import { createEmailQueue } from './queues/email-queue.js';
import { createEmailEnqueuer } from './queues/enqueue.js';
import { createNotificationsQueue } from './queues/notifications.js';
import { createSearchIndexJobs, createSearchIndexQueue } from './queues/search-index.js';
import { connectRedis, createQueueConnection } from './redis/client.js';

async function main(config: Config, logger: AppLogger): Promise<void> {
  // Connect to what the API cannot work without before accepting traffic. A
  // process that would answer every request with an error should not start.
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

  const redis = await connectRedis({
    url: config.redis.url,
    name: 'api',
    onError: (error) => {
      logger.error({ event: 'REDIS_ERROR', err: error });
    },
  });

  // BullMQ gets its own connection, separate from the one for sessions.
  const queueConnection = createQueueConnection({
    url: config.redis.url,
    name: 'api-queue',
    role: 'producer',
    onError: (error) => {
      logger.error({ event: 'REDIS_ERROR', err: error });
    },
  });
  const emailQueue = createEmailQueue({
    connection: queueConnection,
    attempts: config.worker.emailJobAttempts,
  });
  emailQueue.on('error', (error) => {
    logger.error({ event: 'REDIS_ERROR', err: error });
  });
  const emailEnqueuer = createEmailEnqueuer({
    queue: emailQueue,
    emails: createEmailRepository(db),
  });

  // The queue that keeps the search index up to date. The API only adds to it.
  const searchIndexQueue = createSearchIndexQueue({ connection: queueConnection });
  searchIndexQueue.on('error', (error) => {
    logger.error({ event: 'REDIS_ERROR', err: error });
  });

  // Search is the one dependency the API starts without. If Elasticsearch is
  // away, scheduling and the lists work, search answers 503, and the index is
  // created by whoever reaches Elasticsearch first: this, or the indexer.
  const searchClient = createSearchClient(config.elasticsearch);
  const indexReady = ensureIndex(searchClient, config.elasticsearch.index).then(
    (created) => {
      if (created) {
        logger.info({ event: 'ELASTICSEARCH_INDEX_CREATED', index: config.elasticsearch.index });
      }
    },
    (error: unknown) => {
      logger.warn({ event: 'ELASTICSEARCH_UNAVAILABLE', ...describeSearchError(error) });
    },
  );

  // The API never adds an alert, but its dashboard and readiness report show
  // every queue, so it holds a handle on this one too.
  const notificationsQueue = createNotificationsQueue({ connection: queueConnection });
  notificationsQueue.on('error', (error) => {
    logger.error({ event: 'REDIS_ERROR', err: error });
  });

  const app = createApp({
    config,
    db,
    redis,
    logger,
    emailEnqueuer,
    queues: { email: emailQueue, notifications: notificationsQueue, searchIndex: searchIndexQueue },
    searchIndexJobs: createSearchIndexJobs({ queue: searchIndexQueue }),
    searchClient,
  });

  const server = app.listen(config.http.port, () => {
    logger.info({ event: 'API_STARTED', ...describeConfig(config) }, 'API listening');
  });

  // Once, at startup: give a job to any stored email that has none. Such rows
  // exist only if a schedule request was interrupted between its database
  // commit and its enqueue. This does not rebuild the schedule and does not
  // touch jobs that are already in Redis; normally it finds nothing.
  const repairAbort = new AbortController();
  const startupRepair = emailEnqueuer.enqueuePending({}, { signal: repairAbort.signal }).then(
    (repaired) => {
      if (repaired > 0) logger.warn({ event: 'QUEUE_REPAIRED', emails: repaired });
    },
    (error: unknown) => {
      logger.error({ event: 'QUEUE_REPAIR_FAILED', err: error });
    },
  );

  registerShutdown({
    timeoutMs: 10_000,
    // In-flight requests finish first; only then are their connections released.
    steps: [
      { name: 'http-server', run: () => closeHttpServer(server) },
      {
        // The repair uses the database and the queue, so it must have stopped
        // before either is closed. It stops at the next batch boundary.
        name: 'startup-repair',
        run: async () => {
          repairAbort.abort();
          await startupRepair;
        },
      },
      {
        name: 'search',
        run: async () => {
          await indexReady;
          await searchClient.close();
        },
      },
      {
        name: 'queue',
        run: async () => {
          await emailQueue.close();
          await searchIndexQueue.close();
          await notificationsQueue.close();
          // BullMQ may already have ended the connection; this ends it either way.
          queueConnection.disconnect();
        },
      },
      { name: 'database', run: () => db.$disconnect() },
      {
        name: 'redis',
        run: async () => {
          await redis.quit();
        },
      },
    ],
    onEvent: shutdownLogger(logger),
  });
}

/**
 * A process that cannot read its configuration must not start. The message
 * names each offending variable; it has no stack trace because the cause is
 * the environment, not the code. This runs before a logger exists, so it
 * writes plain text to stderr.
 */
function loadConfigOrExit(): Config {
  try {
    return loadApiConfig();
  } catch (error) {
    if (error instanceof EnvValidationError) {
      process.stderr.write(`${error.message}\n`);
      process.exit(1);
    }
    throw error;
  }
}

const config = loadConfigOrExit();
const logger = createLogger({ service: 'api', level: config.log.level, pretty: config.log.pretty });

main(config, logger).catch((error: unknown) => {
  // Reaching here means a required dependency was unavailable at startup.
  logger.fatal(
    { event: 'API_START_FAILED', err: error },
    error instanceof Error ? error.message : 'API failed to start',
  );
  logger.flush();
  process.exit(1);
});
