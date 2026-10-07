import type { estypes } from '@elastic/elasticsearch';
import { HIGHLIGHT_END, HIGHLIGHT_START, type SearchStatus } from './document.js';

/**
 * Builds the search request. See docs/ELASTICSEARCH.md, section 6.
 *
 * Two things here are security properties, not conveniences:
 *
 *   The user's ID is an argument of its own, and the filter on it is written
 *   by this function. There is no way to call it and get a request that reads
 *   another user's emails; a caller cannot leave the filter out, because a
 *   caller never writes it.
 *
 *   What the user typed is only ever the value of a query. It is never joined
 *   into a query string that Elasticsearch would parse, so there is no syntax
 *   in it to inject: `*`, `OR`, `userId:...`, quotes and brackets are words to
 *   look for, nothing more.
 */
export interface SearchParams {
  /** What was typed in the search box. */
  q?: string | undefined;
  statuses?: SearchStatus[] | undefined;
  senderId?: string | undefined;
  /** Bounds on the planned send time, inclusive. */
  from?: Date | undefined;
  to?: Date | undefined;
  page: number;
  pageSize: number;
}

/** Elasticsearch's own limit on `from + size`. Paging past it needs another mechanism. */
export const MAX_RESULT_WINDOW = 10_000;
/** Words of a query that are looked for. A search box does not need more. */
export const MAX_QUERY_TERMS = 12;

/** Where a word is looked for, and how much a match there counts. */
const FIELDS = ['recipient^4', 'recipient.parts^3', 'recipient.prefix^2', 'subject^2', 'bodyText'];

export interface SearchRequest {
  /** Sent with the request, so that only the user's shard is asked. */
  routing: string;
  body: Pick<
    estypes.SearchRequest,
    'query' | 'sort' | 'from' | 'size' | 'highlight' | 'track_total_hits' | '_source'
  >;
}

export function buildSearchRequest(userId: string, params: SearchParams): SearchRequest {
  const filter: estypes.QueryDslQueryContainer[] = [
    // Always, and first.
    { term: { userId } },
  ];
  if (params.statuses && params.statuses.length > 0) {
    filter.push({ terms: { status: params.statuses } });
  }
  if (params.senderId) filter.push({ term: { senderId: params.senderId } });
  if (params.from || params.to) {
    filter.push({
      range: {
        scheduledAt: {
          ...(params.from ? { gte: params.from.toISOString() } : {}),
          ...(params.to ? { lte: params.to.toISOString() } : {}),
        },
      },
    });
  }

  // Every word must be found, each wherever it is: `acme invoice` finds an
  // email to someone at acme whose subject mentions an invoice. One
  // multi_match over all the words would want them all in the same field.
  const words = (params.q ?? '').split(/\s+/).filter(Boolean).slice(0, MAX_QUERY_TERMS);
  const must: estypes.QueryDslQueryContainer[] = words.map((word, index) => ({
    multi_match: {
      query: word,
      fields: FIELDS,
      // The last word is still being typed: `follow` should already find
      // `follow-up`. The words before it are finished and must match whole.
      type: index === words.length - 1 ? 'bool_prefix' : 'best_fields',
      // A "word" can still be several tokens (`acme.com`, `follow-up`), and
      // all of them are wanted.
      operator: 'and',
    },
  }));

  return {
    routing: userId,
    body: {
      query: { bool: { filter, must } },
      // The ID last, so that equal emails keep one order from page to page.
      sort: [
        ...(words.length > 0 ? [{ _score: { order: 'desc' as const } }] : []),
        { scheduledAt: { order: 'desc' as const } },
        { id: { order: 'asc' as const } },
      ],
      from: (params.page - 1) * params.pageSize,
      size: params.pageSize,
      track_total_hits: true,
      _source: { excludes: ['userId'] },
      ...(words.length > 0
        ? {
            highlight: {
              // Not HTML tags. See `segments` in search.service.ts.
              pre_tags: [HIGHLIGHT_START],
              post_tags: [HIGHLIGHT_END],
              fields: {
                subject: { number_of_fragments: 0 },
                bodyText: { number_of_fragments: 2, fragment_size: 160 },
              },
            },
          }
        : {}),
    },
  };
}
