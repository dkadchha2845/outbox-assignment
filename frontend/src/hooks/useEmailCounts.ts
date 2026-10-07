import { useQuery } from '@tanstack/react-query';
import { getEmailCounts } from '../services/emails';

/** Cache keys for everything about emails. Invalidating `emailKeys.all` refreshes all of it. */
export const emailKeys = {
  all: ['emails'] as const,
  counts: ['emails', 'counts'] as const,
  scheduled: (params: object) => ['emails', 'scheduled', params] as const,
  sent: (params: object) => ['emails', 'sent', params] as const,
  detail: (id: string) => ['emails', 'detail', id] as const,
  search: (params: object) => ['emails', 'search', params] as const,
};

/**
 * The numbers beside "Scheduled" and "Sent". They move as the worker sends,
 * so they are refreshed every half minute while the tab is in view. That is
 * the dashboard keeping itself current, and has no part in scheduling.
 */
export function useEmailCounts() {
  return useQuery({
    queryKey: emailKeys.counts,
    queryFn: ({ signal }) => getEmailCounts(signal),
    refetchInterval: 30_000,
  });
}
