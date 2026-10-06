import { afterAll, beforeAll, beforeEach } from 'vitest';
import { createRedis, type RedisClient } from '../../src/redis/client.js';
import { testRedisUrl } from './env.js';

/**
 * Gives a test file a connection to the test Redis database, empties that
 * database before each test, and closes the connection when the file is done.
 */
export function useTestRedis(): RedisClient {
  const errors: Error[] = [];
  const redis = createRedis({
    url: testRedisUrl(),
    name: 'test',
    onError: (error) => errors.push(error),
  });

  beforeAll(async () => {
    await redis.connect();
  });

  beforeEach(async () => {
    await redis.flushdb();
  });

  afterAll(async () => {
    await redis.quit();
  });

  return redis;
}

/** A client aimed at a port where nothing listens: Redis being down. */
export function unreachableRedis(): RedisClient {
  return createRedis({ url: 'redis://127.0.0.1:1/1', name: 'test-unreachable', onError: () => {} });
}
