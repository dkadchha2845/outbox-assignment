import type { Express } from 'express';
import { beforeEach } from 'vitest';
import type { Config } from '../../src/config/index.js';
import type { Database } from '../../src/db/client.js';
import { createApp, type AppDependencies } from '../../src/http/app.js';
import type { RedisClient } from '../../src/redis/client.js';
import { testConfig } from './config.js';
import { useTestDatabase } from './db.js';
import { captureLogs, type LogCapture } from './logs.js';
import { createEmailRepository } from '../../src/modules/emails/email.repository.js';
import type { EmailQueue } from '../../src/queues/email-queue.js';
import { createEmailEnqueuer } from '../../src/queues/enqueue.js';
import { createSearchIndexJobs, type SearchIndexQueue } from '../../src/queues/search-index.js';
import type { QueueSet } from '../../src/queues/queue-set.js';
import { useTestNotificationsQueue, useTestQueue, useTestSearchIndexQueue } from './queue.js';
import { useTestRedis } from './redis.js';

export interface TestApp {
  app: Express;
  config: Config;
  db: Database;
  redis: RedisClient;
  /** The real email queue, on the test Redis database. Emptied before each test. */
  queue: EmailQueue;
  /** The real search-index queue, on the test Redis database. Nothing consumes it unless a test starts a worker. */
  searchIndexQueue: SearchIndexQueue;
  /** All three real queues, as the dashboard and the readiness report see them. */
  queues: QueueSet;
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
    /** Attempts per job and the first backoff, for tests that need retries to happen quickly. */
    queue?: { attempts?: number; backoffMs?: number };
    /** The same for the search-index queue. By default three quick tries. */
    searchIndexQueue?: { attempts?: number; backoffMs?: number };
  } = {},
): TestApp {
  const db = useTestDatabase();
  const redis = useTestRedis();
  const { queue } = useTestQueue(options.queue);
  const { queue: searchIndexQueue } = useTestSearchIndexQueue(options.searchIndexQueue);
  const { queue: notificationsQueue } = useTestNotificationsQueue();
  const queues: QueueSet = {
    email: queue,
    notifications: notificationsQueue,
    searchIndex: searchIndexQueue,
  };
  const logs = captureLogs();
  const config = options.configure ? options.configure(testConfig()) : testConfig();

  const app = createApp({
    config,
    db,
    redis,
    logger: logs.logger,
    // Off unless a test supplies one: no test creates a real mailbox by accident.
    mailboxProvisioner: null,
    emailEnqueuer: createEmailEnqueuer({ queue, emails: createEmailRepository(db) }),
    searchIndexJobs: createSearchIndexJobs({ queue: searchIndexQueue }),
    queues,
    ...options.overrides,
  });

  beforeEach(() => {
    logs.clear();
  });

  return { app, config, db, redis, queue, searchIndexQueue, queues, logs };
}
