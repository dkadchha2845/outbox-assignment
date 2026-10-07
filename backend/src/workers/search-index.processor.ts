import type { AppLogger } from '../lib/logger.js';
import { describeSearchError } from '../modules/search/client.js';
import { SearchIndexError, type SearchIndexer } from '../modules/search/indexer.js';
import { INDEX_CAMPAIGN_JOB } from '../queues/names.js';
import type {
  IndexCampaignJobData,
  IndexEmailsJobData,
  SearchIndexJob,
  SearchIndexJobResult,
} from '../queues/search-index.js';

/**
 * What happens when a `search-index` job runs: the indexer copies the emails
 * the job names from PostgreSQL to Elasticsearch.
 *
 * A job that fails is run again by BullMQ, with a backoff, for about an hour.
 * Running it again is always safe (see indexer.ts).
 */

/**
 * Thrown in place of whatever went wrong. BullMQ stores a failed job's error
 * message and stack in Redis, where the queue dashboard shows them, and
 * Elasticsearch's own errors quote the documents they are about.
 */
export class SearchIndexJobError extends Error {
  constructor(description: { kind: string; type: string; status: number | null }) {
    super(`Search indexing failed: ${description.kind} (${description.type})`);
    this.name = 'SearchIndexJobError';
    this.stack = `${this.name}: ${this.message}`;
  }
}

export type SearchIndexProcessor = (job: SearchIndexJob) => Promise<SearchIndexJobResult>;

export function createSearchIndexProcessor(deps: {
  indexer: SearchIndexer;
  logger: AppLogger;
}): SearchIndexProcessor {
  return async function processSearchIndexJob(job) {
    const about =
      job.name === INDEX_CAMPAIGN_JOB
        ? { campaignId: (job.data as IndexCampaignJobData).campaignId }
        : { emails: (job.data as IndexEmailsJobData).emailIds.length };
    const log = deps.logger.child({ jobId: job.id, job: job.name, ...about });

    try {
      const outcome =
        job.name === INDEX_CAMPAIGN_JOB
          ? await deps.indexer.indexCampaign((job.data as IndexCampaignJobData).campaignId)
          : await deps.indexer.indexEmails((job.data as IndexEmailsJobData).emailIds);
      log.info({ event: 'ELASTICSEARCH_INDEXED', ...outcome });
      return outcome;
    } catch (error) {
      const description =
        error instanceof SearchIndexError
          ? { kind: 'rejected', type: error.type, status: null, failed: error.failed }
          : describeSearchError(error);
      const attempt = job.attemptsMade + 1;
      const lastAttempt = attempt >= (job.opts.attempts ?? 1);
      // Elasticsearch being away is expected and is retried: a warning. Only
      // giving up is an error.
      log[lastAttempt ? 'error' : 'warn']({
        event: 'ELASTICSEARCH_INDEX_FAILED',
        ...description,
        attempt,
        willRetry: !lastAttempt,
      });
      throw new SearchIndexJobError(description);
    }
  };
}
