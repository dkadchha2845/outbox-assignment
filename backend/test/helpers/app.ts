import type { Express } from 'express';
import { beforeEach } from 'vitest';
import type { Config } from '../../src/config/index.js';
import type { Database } from '../../src/db/client.js';
import { createApp, type AppDependencies } from '../../src/http/app.js';
import type { RedisClient } from '../../src/redis/client.js';
import { testConfig } from './config.js';
import { useTestDatabase } from './db.js';
import { captureLogs, type LogCapture } from './logs.js';
import { useTestRedis } from './redis.js';

export interface TestApp {
  app: Express;
  config: Config;
  db: Database;
  redis: RedisClient;
  /** What the app has logged during the current test. */
  logs: LogCapture;
}

/**
 * The real application against the test database and the test Redis database.
 * Both are emptied, and the captured log cleared, before each test. Call once
 * at the top of a `describe`.
 *
 * `configure` may adjust the configuration; `overrides` may replace a
 * dependency, for example with an unreachable Redis client.
 */
export function useTestApp(
  options: {
    configure?: (config: Config) => Config;
    overrides?: Partial<AppDependencies>;
  } = {},
): TestApp {
  const db = useTestDatabase();
  const redis = useTestRedis();
  const logs = captureLogs();
  const config = options.configure ? options.configure(testConfig()) : testConfig();

  const app = createApp({ config, db, redis, logger: logs.logger, ...options.overrides });

  beforeEach(() => {
    logs.clear();
  });

  return { app, config, db, redis, logs };
}
