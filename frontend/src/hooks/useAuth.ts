import { useMutation, useQuery, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { getCurrentUser, signOut } from '../services/auth';
import type { User } from '../types/api';

/** The one cache entry that says who is signed in. */
export const authQueryKey = ['auth', 'me'] as const;

/**
 * What the application knows about the session. The four states are kept
 * apart on purpose:
 *
 *   loading          not asked yet, or asked and not answered
 *   authenticated    the server says who the user is
 *   unauthenticated  the server says nobody is signed in
 *   error            the server could not be asked: no network, or it failed
 *
 * `error` is not `unauthenticated`. A user whose connection dropped is still
 * signed in, and sending them to the login page would be both wrong and alarming.
 */
export type AuthState =
  | { status: 'loading' }
  | { status: 'authenticated'; user: User }
  | { status: 'unauthenticated' }
  | { status: 'error'; retry: () => void };

/**
 * Who is signed in. Every caller shares one query, so the server is asked
 * once however many components want to know.
 */
export function useAuth(): AuthState {
  const query = useQuery({
    queryKey: authQueryKey,
    queryFn: ({ signal }) => getCurrentUser(signal),
    // Who the user is does not change from minute to minute. It is asked
    // again when the window regains focus, which is how signing out in one
    // tab reaches another.
    staleTime: 5 * 60_000,
  });

  // An answer in hand outranks a later failure to refresh it.
  if (query.data) return { status: 'authenticated', user: query.data };
  if (query.data === null) return { status: 'unauthenticated' };
  if (query.isError) return { status: 'error', retry: () => void query.refetch() };
  return { status: 'loading' };
}

/**
 * Forgets the session and everything that was fetched under it. Called on
 * sign-out and when the server says the session is over. Removing the cached
 * data matters: the next person to sign in on this tab must not be shown the
 * previous person's emails for even a moment.
 */
export function forgetSession(queryClient: QueryClient): void {
  queryClient.setQueryData(authQueryKey, null);
  queryClient.removeQueries({ predicate: (query) => query.queryKey[0] !== authQueryKey[0] });
}

/**
 * Signs out. The local state is forgotten only once the server has confirmed
 * that the session is gone: if the request fails, the user is still signed in
 * and is told so, not shown a login page over a session that still works.
 */
export function useSignOut() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: signOut,
    onSuccess: () => forgetSession(queryClient),
  });
}
