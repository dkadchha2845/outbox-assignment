import { QueryClientProvider, useQueryClient, type QueryClient } from '@tanstack/react-query';
import { useEffect, type ReactNode } from 'react';
import { ToastProvider } from '../components/ui/Toast';
import { forgetSession } from '../hooks/useAuth';
import { onUnauthorized } from '../services/api';

/**
 * The one place an expired session is handled. Whatever request the server
 * answers with 401, from whatever screen, the session is forgotten here, and
 * the route guard, seeing nobody signed in, shows the login page. No screen
 * needs code of its own for "the session ran out".
 */
function SessionWatcher() {
  const queryClient = useQueryClient();

  useEffect(() => onUnauthorized(() => forgetSession(queryClient)), [queryClient]);

  return null;
}

/** Everything the screens need around them. */
export function AppProviders({
  queryClient,
  children,
}: {
  queryClient: QueryClient;
  children: ReactNode;
}) {
  return (
    <QueryClientProvider client={queryClient}>
      <SessionWatcher />
      <ToastProvider>{children}</ToastProvider>
    </QueryClientProvider>
  );
}
