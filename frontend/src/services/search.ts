import type { EmailListItem, PaginationMeta } from '../types/api';
import { api, type RequestOptions } from './api';

export interface HighlightSegment {
  text: string;
  match: boolean;
}

export interface SearchResultItem extends EmailListItem {
  highlights: {
    subject?: HighlightSegment[];
    body?: HighlightSegment[][];
  };
}

export interface SearchEmailsParams {
  q?: string | undefined;
  status?: string | undefined;
  senderId?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  page?: number | undefined;
  pageSize?: number | undefined;
}

/**
 * A day from the filter (`2026-10-07`) as an instant the API takes: that time
 * of that day where the reader is. The filter means whole days, so a range is
 * sent from the first millisecond of its first day to the last of its last.
 * A value that is not a day is not sent at all.
 */
export function instantOn(day: string | undefined, time: '00:00:00' | '23:59:59.999') {
  if (!day || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return undefined;
  const at = new Date(`${day}T${time}`);
  return Number.isNaN(at.getTime()) ? undefined : at.toISOString();
}

/** `GET /api/search/emails`: one page of matches, each a list row with where it matched. */
export async function searchEmails(
  params: SearchEmailsParams,
  options?: RequestOptions,
): Promise<{ items: SearchResultItem[]; meta: PaginationMeta }> {
  return api.getPage<SearchResultItem>('/api/search/emails', {
    ...options,
    query: {
      ...options?.query,
      q: params.q,
      status: params.status,
      senderId: params.senderId,
      from: instantOn(params.from, '00:00:00'),
      to: instantOn(params.to, '23:59:59.999'),
      page: params.page,
      pageSize: params.pageSize,
    },
  });
}
