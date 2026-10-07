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

function toStartOfDayISO(dateString: string | undefined): string | undefined {
  if (!dateString) return undefined;
  if (dateString.includes('T')) return dateString;
  const d = new Date(`${dateString}T00:00:00`);
  return isNaN(d.getTime()) ? dateString : d.toISOString();
}

function toEndOfDayISO(dateString: string | undefined): string | undefined {
  if (!dateString) return undefined;
  if (dateString.includes('T')) return dateString;
  const d = new Date(`${dateString}T23:59:59.999`);
  return isNaN(d.getTime()) ? dateString : d.toISOString();
}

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
      from: toStartOfDayISO(params.from),
      to: toEndOfDayISO(params.to),
      page: params.page,
      pageSize: params.pageSize,
    },
  });
}
