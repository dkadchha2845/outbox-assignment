import { useIsFetching, useQueryClient } from '@tanstack/react-query';
import { Outlet } from 'react-router';
import { useAuth } from '../../hooks/useAuth';
import { emailKeys } from '../../hooks/useEmailCounts';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';

/**
 * The frame around the mail views: the sidebar on the left, and on the right
 * the top bar with the current view under it. Measurements are from the
 * Figma (docs/DESIGN.md, section 6).
 */
export function AppShell() {
  const auth = useAuth();
  const queryClient = useQueryClient();
  const refreshing = useIsFetching({ queryKey: emailKeys.all }) > 0;

  // The shell is only ever rendered inside RequireAuth. This is for the type
  // checker, and for the instant between a sign-out and the redirect.
  if (auth.status !== 'authenticated') return null;

  return (
    <div className="flex min-h-dvh">
      <Sidebar user={auth.user} />
      <main className="min-w-0 flex-1 pt-[1.3125rem] pr-4 pl-6">
        <TopBar
          isRefreshing={refreshing}
          // Everything about emails: the counts now, the lists when they exist.
          onRefresh={() => void queryClient.invalidateQueries({ queryKey: emailKeys.all })}
        />
        <div className="mt-4">
          <Outlet />
        </div>
      </main>
    </div>
  );
}
