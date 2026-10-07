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
