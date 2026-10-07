import { afterAll, beforeAll } from 'vitest';
import { createEmailQueue, type EmailQueue } from '../../src/queues/email-queue.js';
import {
  createNotificationsQueue,
  type NotificationsQueue,
} from '../../src/queues/notifications.js';
import { createSearchIndexQueue, type SearchIndexQueue } from '../../src/queues/search-index.js';
import { createQueueConnection, type RedisClient } from '../../src/redis/client.js';
import { testRedisUrl } from './env.js';

export interface TestQueue {
  queue: EmailQueue;
  /** Opens another connection to the test Redis, closed with the rest at the end. */
  connect: (role: 'producer' | 'worker') => RedisClient;
}

/**
 * The real email queue on the test Redis database. Use together with
 * `useTestRedis()` or `useTestApp()`, which empty that database before each
 * test and so remove all jobs.
 */
export function useTestQueue(options: { attempts?: number; backoffMs?: number } = {}): TestQueue {
  const connections: RedisClient[] = [];
  const connect = (role: 'producer' | 'worker'): RedisClient => {
    const connection = createQueueConnection({
      url: testRedisUrl(),
      name: `test-queue-${role}`,
      role,
      onError: () => {},
    });
    connections.push(connection);
    return connection;
  };

  const queue = createEmailQueue({
    connection: connect('producer'),
    attempts: options.attempts ?? 4,
    ...(options.backoffMs === undefined ? {} : { backoffMs: options.backoffMs }),
  });

  beforeAll(async () => {
    await queue.waitUntilReady();
  });

  afterAll(async () => {
    await queue.close();
    await Promise.all(connections.map((connection) => connection.quit().catch(() => undefined)));
  });

  return { queue, connect };
}

/**
 * The real notifications queue on the test Redis database. Use together with
 * `useTestRedis()` or `useTestApp()`, which empty that database before each test.
 */
export function useTestNotificationsQueue(options: { backoffMs?: number } = {}): {
  queue: NotificationsQueue;
} {
  const connection = createQueueConnection({
    url: testRedisUrl(),
    name: 'test-notifications-producer',
    role: 'producer',
    onError: () => {},
  });
  // A 40 ms backoff unless told otherwise, so a retried alert happens within the test.
  const queue = createNotificationsQueue({ connection, backoffMs: options.backoffMs ?? 40 });

  beforeAll(async () => {
    await queue.waitUntilReady();
  });
  afterAll(async () => {
    await queue.close();
    await connection.quit().catch(() => undefined);
  });

  return { queue };
}

/**
 * The real search-index queue on the test Redis database. Use together with
 * `useTestRedis()` or `useTestApp()`, which empty that database before each test.
 */
export function useTestSearchIndexQueue(options: { attempts?: number; backoffMs?: number } = {}): {
  queue: SearchIndexQueue;
} {
  const connection = createQueueConnection({
    url: testRedisUrl(),
    name: 'test-search-index-producer',
    role: 'producer',
    onError: () => {},
  });
  // Three quick tries unless told otherwise, so a failing job finishes within the test.
  const queue = createSearchIndexQueue({
    connection,
    attempts: options.attempts ?? 3,
    backoffMs: options.backoffMs ?? 40,
  });

  beforeAll(async () => {
    await queue.waitUntilReady();
  });
  afterAll(async () => {
    await queue.close();
    await connection.quit().catch(() => undefined);
  });

  return { queue };
}

/**
 * Waits until a condition holds, checking every few milliseconds. For
 * asserting on work that another process or a worker does asynchronously.
 */
export async function waitFor<T>(
  check: () => Promise<T | false | null | undefined> | T | false | null | undefined,
  options: { timeoutMs?: number; intervalMs?: number; what?: string } = {},
): Promise<T> {
  const deadline = Date.now() + (options.timeoutMs ?? 10_000);
  for (;;) {
    const result = await check();
    if (result) return result;
    if (Date.now() > deadline) {
      throw new Error(`Timed out waiting for ${options.what ?? 'the condition'}.`);
    }
    await new Promise((resolve) => setTimeout(resolve, options.intervalMs ?? 25));
  }
}
