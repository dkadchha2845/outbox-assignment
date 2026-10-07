import { useIsFetching, useQueryClient } from '@tanstack/react-query';
import { Outlet, useLocation } from 'react-router';
import { useAuth } from '../../hooks/useAuth';
import { emailKeys } from '../../hooks/useEmailCounts';
import { useMediaQuery, WIDE_LAYOUT } from '../../hooks/useMediaQuery';
import { useSlackOutcome } from '../../hooks/useSlackOutcome';
import { cn } from '../../lib/cn';
import { paths } from '../../lib/paths';
import { ErrorBoundary } from '../ui/ErrorBoundary';
import { Sidebar } from './Sidebar';
import { SidebarDrawer } from './SidebarDrawer';
import { SlackOutcomeContext } from './slack-outcome-context';
import { TopBar } from './TopBar';

/**
 * The frame around the mail views: the sidebar on the left, and on the right
 * the top bar with the current view under it. Measurements are from the
 * Figma (docs/DESIGN.md, section 6).
 *
 * Below 1024 px there is no room for both. The sidebar is then a drawer,
 * opened from a button at the start of the top bar, and the list has the
 * window's whole width.
 */
export function AppShell() {
  const auth = useAuth();
  const queryClient = useQueryClient();
  const refreshing = useIsFetching({ queryKey: emailKeys.all }) > 0;
  const { pathname } = useLocation();
  // Where there is no way to ask (a test without a window to measure), the design's own width.
  const wide = useMediaQuery(WIDE_LAYOUT, true);
  // Read here and not in the Slack section: on a narrow window that section is in a closed drawer.
  const slackOutcome = useSlackOutcome();

  // The shell is only ever rendered inside RequireAuth. This is for the type
  // checker, and for the instant between a sign-out and the redirect.
  if (auth.status !== 'authenticated') return null;

  return (
    <SlackOutcomeContext.Provider value={slackOutcome}>
      <div className="flex min-h-dvh">
        {wide ? <Sidebar user={auth.user} /> : null}
        <main className={cn('min-w-0 flex-1 pt-[1.3125rem] pr-4', wide ? 'pl-6' : 'pl-4')}>
          <TopBar
            leading={wide ? null : <SidebarDrawer user={auth.user} />}
            searchLabel={pathname === paths.sent ? 'Search sent emails' : 'Search scheduled emails'}
            isRefreshing={refreshing}
            // Everything about emails: the counts now, the lists when they exist.
            onRefresh={() => void queryClient.invalidateQueries({ queryKey: emailKeys.all })}
          />
          <div className="mt-4">
            {/* A screen that fails to draw is replaced by a message; the sidebar is not. */}
            <ErrorBoundary resetKey={pathname}>
              <Outlet />
            </ErrorBoundary>
          </div>
        </main>
      </div>
    </SlackOutcomeContext.Provider>
  );
}
