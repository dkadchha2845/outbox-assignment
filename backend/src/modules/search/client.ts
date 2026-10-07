import { Client, errors } from '@elastic/elasticsearch';
import type { Config } from '../../config/index.js';

/**
 * The connection to Elasticsearch, and what its failures mean. See
 * docs/ELASTICSEARCH.md.
 *
 * Elasticsearch holds a copy of each email for searching. PostgreSQL is the
 * source of truth, and nothing but search depends on this client working.
 */
export type SearchClient = Client;

/** Long enough for a bulk request of 500 documents, short enough that a search does not hang. */
const REQUEST_TIMEOUT_MS = 10_000;

export function createSearchClient(
  config: Config['elasticsearch'],
  options: { requestTimeoutMs?: number } = {},
): SearchClient {
  return new Client({
    node: config.url,
    ...(config.apiKey ? { auth: { apiKey: config.apiKey } } : {}),
    requestTimeout: options.requestTimeoutMs ?? REQUEST_TIMEOUT_MS,
    // Retrying is the job queue's business for writes, and the caller's for a
    // search; a second try here would only double the wait.
    maxRetries: 0,
    name: 'reachinbox',
  });
}

/**
 * What went wrong, as far as a caller needs to act on it:
 *
 *   unavailable    Elasticsearch could not be reached, did not answer in time,
 *                  or said it is overloaded. Trying again later is right.
 *   missing_index  The index, or the alias, is not there. Create it and try again.
 *   rejected       Elasticsearch understood the request and refused it. Trying
 *                  the same thing again will be refused again.
 *   unknown        Anything else.
 */
export type SearchErrorKind = 'unavailable' | 'missing_index' | 'rejected' | 'unknown';

const errorTypeOf = (error: errors.ResponseError): string | null => {
  const body = error.meta.body as { error?: { type?: unknown } | string } | undefined;
  const type = typeof body?.error === 'object' ? body.error.type : null;
  return typeof type === 'string' ? type : null;
};

export function searchErrorKind(error: unknown): SearchErrorKind {
  if (
    error instanceof errors.ConnectionError ||
    error instanceof errors.TimeoutError ||
    error instanceof errors.NoLivingConnectionsError ||
    error instanceof errors.RequestAbortedError
  ) {
    return 'unavailable';
  }
  if (error instanceof errors.ResponseError) {
    const status = error.meta.statusCode ?? 0;
    const type = errorTypeOf(error);
    if (type === 'index_not_found_exception') return 'missing_index';
    if (status === 429 || status >= 500) return 'unavailable';
    if (status >= 400) return 'rejected';
  }
  return 'unknown';
}

/**
 * A description of a failure that is safe to log. The client's own error
 * objects carry the request, and a request carries documents: recipients,
 * subjects, bodies. Log this, never the error.
 */
export function describeSearchError(error: unknown): {
  kind: SearchErrorKind;
  type: string;
  status: number | null;
} {
  const kind = searchErrorKind(error);
  if (error instanceof errors.ResponseError) {
    return {
      kind,
      type: errorTypeOf(error) ?? 'response_error',
      status: error.meta.statusCode ?? null,
    };
  }
  return { kind, type: error instanceof Error ? error.name : 'unknown', status: null };
}
