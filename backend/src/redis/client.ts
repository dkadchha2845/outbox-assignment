import { Redis } from 'ioredis';

export type RedisClient = Redis;

export interface RedisOptions {
  url: string;
  /** Shown in `CLIENT LIST` on the server, to tell connections apart. */
  name: string;
  /** Called for every connection-level error. ioredis reconnects by itself. */
  onError: (error: Error) => void;
}

const CONNECT_TIMEOUT_MS = 5000;

/**
 * A Redis connection for request/response work: sessions, request rate limits,
 * health checks. It is tuned to fail fast. If Redis is unreachable, a command
 * is rejected immediately instead of queueing behind a reconnect, so an HTTP
 * request gets an answer (an error, or a fail-open decision) and never hangs.
 *
 * BullMQ needs the opposite behavior and creates its own connections.
 */
export function createRedis(options: RedisOptions): RedisClient {
  const client = new Redis(options.url, {
    connectionName: options.name,
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 1,
    connectTimeout: CONNECT_TIMEOUT_MS,
    commandTimeout: 2000,
    // Keep trying to reconnect forever, backing off to two seconds.
    retryStrategy: (attempt) => Math.min(attempt * 200, 2000),
  });

  // Without a listener, ioredis prints connection errors to the console.
  client.on('error', options.onError);

  return client;
}

/**
 * Creates a connection and waits until it is usable. Rejects if Redis cannot
 * be reached, so a process that depends on Redis fails at startup with a clear
 * reason.
 */
export async function connectRedis(options: RedisOptions): Promise<RedisClient> {
  const client = createRedis(options);
  try {
    await client.connect();
    await client.ping();
    return client;
  } catch (error) {
    client.disconnect();
    throw new Error(`Could not connect to Redis at ${new URL(options.url).host}`, { cause: error });
  }
}

export type QueueConnectionRole = 'producer' | 'worker';

/**
 * A Redis connection for BullMQ.
 *
 * The two roles need different behavior when Redis is unreachable:
 *
 *   producer  The API adding jobs. A command sent while disconnected is
 *             rejected at once instead of being queued in memory. Note that
 *             this alone does not make `queue.add()` fail fast: BullMQ first
 *             waits for the connection to be ready, without a limit. Callers
 *             that must not hang put their own time limit around adding jobs
 *             (see queues/enqueue.ts).
 *
 *   worker    The process consuming jobs. It must never give up: it blocks
 *             waiting for work, and when Redis comes back it should simply
 *             resume. BullMQ requires `maxRetriesPerRequest: null` for this.
 *
 * Either way the connection reconnects forever with a short backoff.
 */
export function createQueueConnection(
  options: RedisOptions & { role: QueueConnectionRole },
): RedisClient {
  const client = new Redis(options.url, {
    connectionName: options.name,
    connectTimeout: CONNECT_TIMEOUT_MS,
    retryStrategy: (attempt) => Math.min(attempt * 200, 2000),
    ...(options.role === 'worker'
      ? { maxRetriesPerRequest: null }
      : { maxRetriesPerRequest: 1, enableOfflineQueue: false }),
  });

  client.on('error', options.onError);

  return client;
}
