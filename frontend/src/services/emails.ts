import type { EmailDetail, EmailListItem, PaginationMeta } from '../types/api';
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

/** The two ways an email can have finished. */
export type SentStatus = 'sent' | 'failed';

/** `GET /api/emails/sent`: sent or failed, most recent first. `status` narrows it to one. */
export function listSentEmails(
  params: PageParams & { status?: SentStatus | undefined },
  signal?: AbortSignal,
): Promise<EmailPage> {
  return api.getPage<EmailListItem>('/api/emails/sent', { query: { ...params }, signal });
}

/** `GET /api/emails/:id`. Rejects with a 404 for an email that is not the user's, or is nobody's. */
export function getEmail(id: string, signal?: AbortSignal): Promise<EmailDetail> {
  return api.get<EmailDetail>(`/api/emails/${encodeURIComponent(id)}`, { signal });
}
