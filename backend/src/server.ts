import { EnvValidationError } from './config/env.js';
import { describeConfig, loadConfig, type Config } from './config/index.js';
import { createDatabase } from './db/client.js';
import { createApp } from './http/app.js';
import { closeHttpServer, registerShutdown } from './lib/shutdown.js';
import { connectRedis } from './redis/client.js';

// Logging is deliberately minimal here; the structured logger replaces it in Task 3.6.
const log = (line: string): void => {
  process.stdout.write(`${line}\n`);
};
const logError = (label: string, error: unknown): void => {
  process.stderr.write(
    `${label}: ${error instanceof Error ? (error.stack ?? error.message) : String(error)}\n`,
  );
};

async function main(): Promise<void> {
  const config = loadConfigOrExit();

  // Connect to what the API cannot work without before accepting traffic. A
  // process that would answer every request with an error should not start.
  const db = createDatabase(config.database);
  await db.$queryRaw`SELECT 1`;
  const redis = await connectRedis({
    url: config.redis.url,
    name: 'api',
    onError: (error) => logError('redis', error),
  });

  const app = createApp({
    config,
    db,
    redis,
    reportUnexpectedError: (error) => logError('unexpected error', error),
    reportInfrastructureError: (error) => logError('infrastructure error', error),
  });

  const server = app.listen(config.http.port, () => {
    log(`API listening on port ${config.http.port}`);
    log(JSON.stringify(describeConfig(config)));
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
    onEvent: (event) => log(`shutdown: ${event.type}`),
  });
}

/**
 * A process that cannot read its configuration must not start. The message
 * names each offending variable; it has no stack trace because the cause is
 * the environment, not the code.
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

main().catch((error: unknown) => {
  // Reaching here means a required dependency was unavailable at startup.
  process.stderr.write(
    `API failed to start: ${error instanceof Error ? error.message : String(error)}\n`,
  );
  process.exit(1);
});
