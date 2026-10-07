import { QueryClient } from '@tanstack/react-query';
import { ApiError } from '../services/api';

/** How many times a failed read is tried again. */
const MAX_RETRIES = 2;

/**
 * The cache of everything read from the server, with this application's rules:
 *
 *   A read that failed for a reason that will not change (not found, not
 *   allowed, not valid, signed out) is not tried again. One that could not
 *   reach the server, or met a server error, is tried twice more.
 *
 *   A write is never repeated automatically. Whether it is safe to send again
 *   is the caller's decision (scheduling sends an Idempotency-Key for exactly
 *   that reason).
 *
 *   Data is treated as fresh for a few seconds, so that moving between views
 *   does not refetch what was fetched a moment ago, and is refreshed when the
 *   window regains focus.
 */
export function createQueryClient(options: { retryDelayMs?: number } = {}): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 15_000,
        refetchOnWindowFocus: true,
        retry: (failureCount, error) =>
          error instanceof ApiError && error.isRetryable && failureCount < MAX_RETRIES,
        // Set by tests, so that they do not wait out a real backoff.
        ...(options.retryDelayMs === undefined ? {} : { retryDelay: options.retryDelayMs }),
      },
      mutations: { retry: false },
    },
  });
}
