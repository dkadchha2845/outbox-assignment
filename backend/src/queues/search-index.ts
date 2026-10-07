import { Queue, type Job } from 'bullmq';
import { withTimeout } from '../lib/timeout.js';
import type { RedisClient } from '../redis/client.js';
import {
  INDEX_CAMPAIGN_JOB,
  INDEX_EMAILS_JOB,
  indexCampaignJobId,
  SEARCH_INDEX_QUEUE,
} from './names.js';

/**
 * The queue that keeps the search index up to date. See
 * docs/ELASTICSEARCH.md, section 3, and docs/QUEUE_DESIGN.md.
 *
 * Like every job in this system, these carry identifiers and nothing else.
 * What is written to the index is read from PostgreSQL when the job runs.
 */
export interface IndexCampaignJobData {
  campaignId: string;
}
export interface IndexEmailsJobData {
  emailIds: string[];
}
export type SearchIndexJobData = IndexCampaignJobData | IndexEmailsJobData;

export interface SearchIndexJobResult {
  indexed: number;
  /** Documents the index already had at this version or a later one. */
  current: number;
  missing: number;
}

export type SearchIndexJobName = typeof INDEX_CAMPAIGN_JOB | typeof INDEX_EMAILS_JOB;
export type SearchIndexQueue = Queue<SearchIndexJobData, SearchIndexJobResult, SearchIndexJobName>;
export type SearchIndexJob = Job<SearchIndexJobData, SearchIndexJobResult, SearchIndexJobName>;

/**
 * Ten tries, 7 s apart at first and doubling: 7 s, 14 s, ... 30 min, an hour
 * in all. Far more patient than an email job, because nothing is lost by
 * waiting: Elasticsearch being away for an hour should end with the index
 * caught up, not with failed jobs to clean up.
 */
export const SEARCH_INDEX_ATTEMPTS = 10;
export const SEARCH_INDEX_BACKOFF_MS = 7000;

const HOUR_SECONDS = 3600;
const DAY_SECONDS = 24 * HOUR_SECONDS;

export function createSearchIndexQueue(options: {
  /** A connection made with `createQueueConnection({ role: 'producer' })`. */
  connection: RedisClient;
  /** Shortened by tests so that a retry happens within the test. */
  attempts?: number;
  backoffMs?: number;
}): SearchIndexQueue {
  return new Queue(SEARCH_INDEX_QUEUE, {
    connection: options.connection,
    defaultJobOptions: {
      attempts: options.attempts ?? SEARCH_INDEX_ATTEMPTS,
      backoff: { type: 'exponential', delay: options.backoffMs ?? SEARCH_INDEX_BACKOFF_MS },
      // There is one of these for every change to every email. They are of
      // no interest once done, and the index itself is the record.
      removeOnComplete: { age: HOUR_SECONDS, count: 1000 },
      // A job that used up an hour of tries stays where it can be seen, on
      // the queue dashboard, until `npm run search:reindex` has put it right.
      removeOnFail: { age: 7 * DAY_SECONDS },
    },
  });
}

/** What the rest of the system uses to say "the index is out of date for these". */
export interface SearchIndexJobs {
  campaignScheduled(campaignId: string): Promise<void>;
  emailsChanged(emailIds: string[]): Promise<void>;
}

/**
 * BullMQ waits for Redis without a limit. Whoever calls this is in the middle
 * of something that matters more than search, and must not wait long.
 */
const DEFAULT_ADD_TIMEOUT_MS = 2000;

export function createSearchIndexJobs(deps: {
  queue: SearchIndexQueue;
  addTimeoutMs?: number;
}): SearchIndexJobs {
  const timeout = deps.addTimeoutMs ?? DEFAULT_ADD_TIMEOUT_MS;
  return {
    async campaignScheduled(campaignId) {
      await withTimeout(
        deps.queue.add(
          INDEX_CAMPAIGN_JOB,
          { campaignId },
          { jobId: indexCampaignJobId(campaignId) },
        ),
        timeout,
        'Adding the index-campaign job',
      );
    },
    async emailsChanged(emailIds) {
      if (emailIds.length === 0) return;
      await withTimeout(
        deps.queue.add(INDEX_EMAILS_JOB, { emailIds }),
        timeout,
        'Adding the index-emails job',
      );
    },
  };
}

/** For processes and tests that have no search index to keep: does nothing. */
export const noSearchIndexJobs: SearchIndexJobs = {
  campaignScheduled: () => Promise.resolve(),
  emailsChanged: () => Promise.resolve(),
};
