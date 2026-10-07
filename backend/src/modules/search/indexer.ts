import type { EmailForIndexing, EmailRepository } from '../emails/email.repository.js';
import { searchErrorKind, type SearchClient } from './client.js';
import { toSearchDocument } from './document.js';
import { ensureIndex } from './index-definition.js';

/**
 * Copies emails from PostgreSQL into the search index. See
 * docs/ELASTICSEARCH.md, section 3.
 *
 * Two rules make this safe to run late, twice, or out of order:
 *
 *   It is given IDs, never data. What it writes is the row as it is at the
 *   moment of writing, so a job that was delayed or retried writes current
 *   state, not what was true when it was added.
 *
 *   Every write carries the row's `version`, which the database increments on
 *   each change, as an external version. Elasticsearch accepts a write only if
 *   its version is higher than the one it holds. Two writes that arrive in the
 *   wrong order therefore end the same way as two that arrive in the right
 *   one: with the newer document.
 */

export interface IndexOutcome {
  /** Documents written. */
  indexed: number;
  /** Documents the index already had at this version or a later one. Not a failure. */
  current: number;
  /** IDs that were asked for and are not in the database. */
  missing: number;
}

/**
 * Some documents of a bulk request were refused. The message has counts and
 * Elasticsearch's error type, and nothing from the documents: Elasticsearch's
 * own messages quote field values.
 */
export class SearchIndexError extends Error {
  constructor(
    readonly failed: number,
    readonly outOf: number,
    /** For example `strict_dynamic_mapping_exception`. */
    readonly type: string,
  ) {
    super(`${failed} of ${outOf} documents were not indexed (${type})`);
    this.name = 'SearchIndexError';
  }
}

export interface SearchIndexer {
  /** @throws SearchIndexError, or the client's error if Elasticsearch could not be reached. */
  indexEmails(ids: string[]): Promise<IndexOutcome>;
  /** Every email of one campaign, a page at a time. */
  indexCampaign(campaignId: string): Promise<IndexOutcome>;
  /** Writes rows that are already in hand to a named index. Used by the reindex. */
  writeTo(index: string, rows: EmailForIndexing[]): Promise<IndexOutcome>;
}

/** Rows read from PostgreSQL and sent to Elasticsearch at a time. */
export const INDEX_PAGE_SIZE = 500;
/** One bulk request stays under this, however long the bodies are. */
const MAX_BULK_BYTES = 5 * 1024 * 1024;

const VERSION_CONFLICT = 'version_conflict_engine_exception';
const INDEX_NOT_FOUND = 'index_not_found_exception';

export function createSearchIndexer(deps: {
  client: SearchClient;
  /** The alias all reads and writes go through. */
  alias: string;
  emails: Pick<EmailRepository, 'findForIndexing' | 'pageCampaignForIndexing'>;
  pageSize?: number;
  maxBulkBytes?: number;
}): SearchIndexer {
  const { client, alias, emails } = deps;
  const pageSize = deps.pageSize ?? INDEX_PAGE_SIZE;
  const maxBulkBytes = deps.maxBulkBytes ?? MAX_BULK_BYTES;

  /** One bulk request. Returns what happened to each document, by Elasticsearch's own account. */
  const bulk = async (
    index: string,
    rows: EmailForIndexing[],
    viaAlias: boolean,
  ): Promise<{ indexed: number; current: number; failures: string[] }> => {
    const response = await client.bulk({
      index,
      // A write to a name that does not exist must fail. Without this,
      // Elasticsearch would create an index of that name with guessed types.
      ...(viaAlias ? { require_alias: true } : {}),
      operations: rows.flatMap((row) => [
        {
          index: {
            _id: row.id,
            routing: row.userId,
            version: row.version,
            version_type: 'external' as const,
          },
        },
        toSearchDocument(row),
      ]),
    });

    let indexed = 0;
    let current = 0;
    const failures: string[] = [];
    // `errors: false` is not taken on trust: every item is looked at.
    for (const item of response.items) {
      const result = item.index;
      if (result?.error) {
        // The index already has this version or a newer one: what was wanted.
        if (result.error.type === VERSION_CONFLICT) current += 1;
        else failures.push(result.error.type);
      } else if (result && result.status >= 200 && result.status < 300) {
        indexed += 1;
      } else {
        failures.push(`http_${result?.status ?? 'unknown'}`);
      }
    }
    return { indexed, current, failures };
  };

  /** Cuts rows into bulk requests that stay under the size limit. */
  const batches = (rows: EmailForIndexing[]): EmailForIndexing[][] => {
    const out: EmailForIndexing[][] = [];
    let batch: EmailForIndexing[] = [];
    let bytes = 0;
    for (const row of rows) {
      const size = row.campaign.bodyText.length + row.campaign.subject.length + 1024;
      if (batch.length > 0 && bytes + size > maxBulkBytes) {
        out.push(batch);
        batch = [];
        bytes = 0;
      }
      batch.push(row);
      bytes += size;
    }
    if (batch.length > 0) out.push(batch);
    return out;
  };

  const write = async (
    index: string,
    rows: EmailForIndexing[],
    viaAlias: boolean,
  ): Promise<IndexOutcome> => {
    const total: IndexOutcome = { indexed: 0, current: 0, missing: 0 };
    for (const batch of batches(rows)) {
      let result: Awaited<ReturnType<typeof bulk>>;
      try {
        result = await bulk(index, batch, viaAlias);
      } catch (error) {
        if (!viaAlias || searchErrorKind(error) !== 'missing_index') throw error;
        result = { indexed: 0, current: 0, failures: [INDEX_NOT_FOUND] };
      }
      // The alias is not there: Elasticsearch is new, or was emptied. Create
      // the index and try once more. This is also how the index comes to
      // exist when Elasticsearch was down while the API started.
      if (
        viaAlias &&
        result.failures.length > 0 &&
        result.failures.every((type) => type === INDEX_NOT_FOUND)
      ) {
        await ensureIndex(client, alias);
        result = await bulk(index, batch, viaAlias);
      }
      if (result.failures.length > 0) {
        // The documents that were accepted stay written. The job that called
        // this fails and runs again; the second time they are "current".
        throw new SearchIndexError(
          result.failures.length,
          batch.length,
          result.failures[0] ?? 'unknown',
        );
      }
      total.indexed += result.indexed;
      total.current += result.current;
    }
    return total;
  };

  return {
    writeTo: (index, rows) => write(index, rows, false),

    async indexEmails(ids) {
      const unique = [...new Set(ids)];
      const outcome: IndexOutcome = { indexed: 0, current: 0, missing: 0 };
      for (let from = 0; from < unique.length; from += pageSize) {
        const wanted = unique.slice(from, from + pageSize);
        const rows = await emails.findForIndexing(wanted);
        const written = await write(alias, rows, true);
        outcome.indexed += written.indexed;
        outcome.current += written.current;
        outcome.missing += wanted.length - rows.length;
      }
      return outcome;
    },

    async indexCampaign(campaignId) {
      const outcome: IndexOutcome = { indexed: 0, current: 0, missing: 0 };
      let afterSequence: number | undefined;
      for (;;) {
        const rows = await emails.pageCampaignForIndexing({
          campaignId,
          afterSequence,
          limit: pageSize,
        });
        if (rows.length === 0) return outcome;
        const written = await write(alias, rows, true);
        outcome.indexed += written.indexed;
        outcome.current += written.current;
        afterSequence = rows.at(-1)?.sequence;
        if (rows.length < pageSize) return outcome;
      }
    },
  };
}
