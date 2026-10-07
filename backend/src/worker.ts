import { EnvValidationError } from './config/env.js';
import { describeConfig, loadConfig, type Config } from './config/index.js';
import { createDatabase } from './db/client.js';
import { createSecretBox } from './lib/crypto.js';
import { createLogger, type AppLogger } from './lib/logger.js';
import { registerShutdown, shutdownLogger } from './lib/shutdown.js';
import { createEmailRepository } from './modules/emails/email.repository.js';
import { createMailTransport } from './modules/mail/index.js';
import { createSendLimiter } from './modules/rate-limit/limiter.js';
import { smtpPasswordReader } from './modules/senders/smtp-password.js';
import { createQueueConnection } from './redis/client.js';
import { createEmailProcessor } from './workers/email-send.processor.js';
import { createEmailSendWorker } from './workers/email-send.worker.js';

/**
 * The worker process: takes email jobs from Redis as they come due and sends
 * them. It serves no HTTP. Run as many copies as needed.
 */
async function main(config: Config, logger: AppLogger): Promise<void> {
  const transport = createMailTransport(config, {
    readSmtpPassword: smtpPasswordReader(createSecretBox(config.encryptionKey)),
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

  const worker = createEmailSendWorker({
    connection,
    concurrency: config.worker.concurrency,
    lockDurationMs: config.worker.lockDurationMs,
    processor: createEmailProcessor({
      emails: createEmailRepository(db),
      transport,
      logger,
      claimStaleAfterMs: config.worker.claimStaleAfterMs,
      limiter,
      sendingLimits: config.sending,
    }),
    logger,
  });
  await worker.waitUntilReady();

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
