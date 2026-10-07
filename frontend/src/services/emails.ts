import type { EmailListItem, PaginationMeta } from '../types/api';
import { api } from './api';

/** `GET /api/emails/counts`: how many emails are in each state, for the sidebar. */
export interface EmailCounts {
  scheduled: number;
  sent: number;
  failed: number;
}

export function getEmailCounts(signal?: AbortSignal): Promise<EmailCounts> {
  return api.get<EmailCounts>('/api/emails/counts', { signal });
}

/** One page of a list, with the totals the server counted. */
export interface EmailPage {
  items: EmailListItem[];
  meta: PaginationMeta;
}

export interface PageParams {
  page: number;
  pageSize: number;
}

/** `GET /api/emails/scheduled`: waiting or being sent, soonest first. */
export function listScheduledEmails(params: PageParams, signal?: AbortSignal): Promise<EmailPage> {
  return api.getPage<EmailListItem>('/api/emails/scheduled', { query: { ...params }, signal });
}
