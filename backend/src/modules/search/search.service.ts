import type { PaginationMeta } from '../../http/envelope.js';
import { serviceUnavailable } from '../../lib/errors.js';
import type { AppLogger } from '../../lib/logger.js';
import type { EmailListItem } from '../emails/email.service.js';
import { describeSearchError, type SearchClient } from './client.js';
import { HIGHLIGHT_END, HIGHLIGHT_START, type SearchDocument } from './document.js';
import { buildSearchRequest, type SearchParams } from './query.js';

/**
 * A piece of a highlighted text: either a stretch that matched the search or
 * the text around one. The dashboard renders these as text nodes, so nothing
 * that was in an email's subject or body is ever treated as markup.
 */
export interface HighlightSegment {
  text: string;
  match: boolean;
}

/** A list row, plus where the search matched. */
export interface SearchResultItem extends EmailListItem {
  highlights: {
    /** The whole subject, cut into segments. Absent if nothing in it matched. */
    subject?: HighlightSegment[];
    /** Up to two excerpts of the body. Absent if nothing in it matched. */
    body?: HighlightSegment[][];
  };
}

export interface SearchService {
  /** @throws AppError 503 `SEARCH_UNAVAILABLE` when Elasticsearch cannot answer. */
  searchEmails(
    userId: string,
    params: SearchParams,
  ): Promise<{ items: SearchResultItem[]; meta: PaginationMeta }>;
}

const PREVIEW_LENGTH = 140;

function previewOf(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  return flat.length <= PREVIEW_LENGTH ? flat : `${flat.slice(0, PREVIEW_LENGTH - 1).trimEnd()}…`;
}

/**
 * Cuts a highlighted string from Elasticsearch into segments. The marks are
 * two private-use characters that are removed from everything indexed
 * (document.ts), so a mark found here was put there by Elasticsearch.
 */
export function segments(highlighted: string): HighlightSegment[] {
  const out: HighlightSegment[] = [];
  let rest = highlighted;
  while (rest.length > 0) {
    const start = rest.indexOf(HIGHLIGHT_START);
    if (start === -1) {
      out.push({ text: rest, match: false });
      break;
    }
    if (start > 0) out.push({ text: rest.slice(0, start), match: false });
    const end = rest.indexOf(HIGHLIGHT_END, start + 1);
    const matched = rest.slice(start + 1, end === -1 ? undefined : end);
    if (matched.length > 0) out.push({ text: matched, match: true });
    rest = end === -1 ? '' : rest.slice(end + 1);
  }
  return out;
}

type Hit = Omit<SearchDocument, 'userId'>;

export function createSearchService(deps: {
  client: SearchClient;
  /** The alias all reads and writes go through. */
  alias: string;
  logger: AppLogger;
}): SearchService {
  return {
    async searchEmails(userId, params) {
      const { routing, body } = buildSearchRequest(userId, params);

      let response;
      try {
        response = await deps.client.search<Hit>({ index: deps.alias, routing, ...body });
      } catch (error) {
        // The error object holds the request, and the request holds what the
        // user searched for. Only its description is logged.
        deps.logger.warn({
          event: 'ELASTICSEARCH_UNAVAILABLE',
          userId,
          ...describeSearchError(error),
        });
        throw serviceUnavailable(
          'SEARCH_UNAVAILABLE',
          'Search is not available right now. Your emails are safe, and the Scheduled and Sent lists still work.',
        );
      }

      const total =
        typeof response.hits.total === 'number'
          ? response.hits.total
          : (response.hits.total?.value ?? 0);

      const items = response.hits.hits.flatMap((hit): SearchResultItem[] => {
        const source = hit._source;
        if (!source) return [];
        const subject = hit.highlight?.subject?.[0];
        const body = hit.highlight?.bodyText;
        return [
          {
            id: source.id,
            recipient: source.recipient,
            subject: source.subject,
            preview: previewOf(source.bodyText),
            status: source.status,
            scheduledAt: source.scheduledAt,
            deferredUntil: source.deferredUntil ?? null,
            sentAt: source.sentAt ?? null,
            failedAt: source.failedAt ?? null,
            failureReason: source.failureReason ?? null,
            sender: {
              id: source.senderId,
              email: source.senderEmail,
              displayName: source.senderName,
            },
            campaignId: source.campaignId,
            highlights: {
              ...(subject ? { subject: segments(subject) } : {}),
              ...(body && body.length > 0 ? { body: body.map(segments) } : {}),
            },
          },
        ];
      });

      return {
        items,
        meta: {
          page: params.page,
          pageSize: params.pageSize,
          total,
          totalPages: Math.ceil(total / params.pageSize),
        },
      };
    },
  };
}
