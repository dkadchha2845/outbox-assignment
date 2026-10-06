import { EnvValidationError } from './config/env.js';
import { describeConfig, loadConfig, type Config } from './config/index.js';
import { createDatabase } from './db/client.js';
import { createApp } from './http/app.js';
import { createLogger, type AppLogger } from './lib/logger.js';
import { closeHttpServer, registerShutdown, shutdownLogger } from './lib/shutdown.js';
import { connectRedis } from './redis/client.js';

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

  const app = createApp({ config, db, redis, logger });

  const server = app.listen(config.http.port, () => {
    logger.info({ event: 'API_STARTED', ...describeConfig(config) }, 'API listening');
  });

  registerShutdown({
    timeoutMs: 10_000,
    // In-flight requests finish first; only then are their connections released.
    steps: [
      { name: 'http-server', run: () => closeHttpServer(server) },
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
