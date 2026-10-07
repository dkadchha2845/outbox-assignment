import { Worker } from 'bullmq';
import type { AppLogger } from '../lib/logger.js';
import { SEARCH_INDEX_QUEUE } from '../queues/names.js';
import type {
  SearchIndexJobData,
  SearchIndexJobName,
  SearchIndexJobResult,
} from '../queues/search-index.js';
import type { RedisClient } from '../redis/client.js';
import type { SearchIndexProcessor } from './search-index.processor.js';

export type SearchIndexWorker = Worker<
  SearchIndexJobData,
  SearchIndexJobResult,
  SearchIndexJobName
>;

/**
 * Starts consuming the search-index queue. Only BullMQ wiring: what a job
 * does is in search-index.processor.ts.
 *
 * It runs in the worker process beside the email worker and shares nothing
 * with it but the process. Elasticsearch being slow or down occupies these
 * slots and no others.
 */
export function createSearchIndexWorker(options: {
  /** A connection made with `createQueueConnection({ role: 'worker' })`. */
  connection: RedisClient;
  processor: SearchIndexProcessor;
  logger: AppLogger;
  concurrency?: number;
}): SearchIndexWorker {
  const worker: SearchIndexWorker = new Worker(SEARCH_INDEX_QUEUE, options.processor, {
    connection: options.connection,
    // Each job is one or two bulk requests. A few at a time keeps up with
    // sending without crowding a single-node cluster.
    concurrency: options.concurrency ?? 4,
  });

  worker.on('error', (error) => {
    options.logger.error({ event: 'REDIS_ERROR', err: error });
  });

  return worker;
}
