import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useSearchParams } from 'react-router';
import { getEmail, listScheduledEmails, listSentEmails, type EmailPage, type SentStatus } from '../services/emails';
import { emailKeys } from './useEmailCounts';

/** Rows per page. The server pages; the browser never holds more than this. */
export const PAGE_SIZE = 25;

/**
 * How often a list is fetched again while its tab is in view. Emails leave
 * the Scheduled list and arrive in Sent as the worker sends them, and a list
 * that only changed on reload would look stuck. This keeps the screen
 * current; it has no part in scheduling, which is BullMQ's.
 */
export const LIST_REFRESH_MS = 15_000;

/**
 * Which page is shown, read from the address (`?page=3`), so that a reload
 * and the Back button keep it. Anything that is not a positive whole number
 * is page 1.
 */
export function usePageParam(): number {
  const [search] = useSearchParams();
  const page = Number(search.get('page'));
  return Number.isInteger(page) && page >= 1 ? page : 1;
}

/** What every list query shares. */
const listOptions = {
  // While the next page is on its way, the current one stays on screen.
  placeholderData: keepPreviousData as any,
  // Not while the tab is hidden: TanStack Query pauses the interval then.
  refetchInterval: LIST_REFRESH_MS,
} as const;

/** One page of the Scheduled list. */
export function useScheduledEmails(page: number, options?: { enabled?: boolean }) {
  const params = { page, pageSize: PAGE_SIZE };
  return useQuery<EmailPage>({
    queryKey: emailKeys.scheduled(params),
    queryFn: ({ signal }) => listScheduledEmails(params, signal),
    ...listOptions,
    ...(options?.enabled !== undefined ? { enabled: options.enabled } : {}),
  });
}

/**
 * Which finished emails the Sent view shows, read from the address
 * (`?status=failed`). Anything but the two real values means all of them.
 */
export function useStatusParam(): SentStatus | undefined {
  const [search] = useSearchParams();
  const status = search.get('status');
  return status === 'sent' || status === 'failed' ? status : undefined;
}

/** One page of the Sent list: everything that was sent or failed, or one of the two. */
export function useSentEmails(page: number, status?: SentStatus, options?: { enabled?: boolean }) {
  const params = { page, pageSize: PAGE_SIZE, status };
  return useQuery<EmailPage>({
    queryKey: emailKeys.sent(params),
    queryFn: ({ signal }) => listSentEmails(params, signal),
    ...listOptions,
    ...(options?.enabled !== undefined ? { enabled: options.enabled } : {}),
  });
}

/**
 * One email in full. While it is still waiting or being sent it is fetched
 * again on the lists' interval, so that an open detail view turns to "Sent"
 * by itself; once it has finished it does not change, and is left alone.
 */
export function useEmail(id: string) {
  return useQuery({
    queryKey: emailKeys.detail(id),
    queryFn: ({ signal }) => getEmail(id, signal),
    refetchInterval: (query) => {
      const status = query.state.data?.status;
      return status === 'scheduled' || status === 'processing' ? LIST_REFRESH_MS : false;
    },
  });
}
