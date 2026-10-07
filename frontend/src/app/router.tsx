import { createBrowserRouter, Navigate, Outlet, useLocation, type RouteObject } from 'react-router';
import { AppShell } from '../components/layout/AppShell';
import { paths } from '../lib/paths';
import { onlySlackOutcome } from '../lib/slack-outcome';
import { RequireAnonymous, RequireAuth } from './guards';
import { EmailDetailPage } from '../pages/EmailDetailPage';
import { LoginPage } from '../pages/LoginPage';
import { NotFoundPage } from '../pages/NotFoundPage';
import { RouteErrorPage } from '../pages/RouteErrorPage';
import { ScheduledPage } from '../pages/ScheduledPage';
import { SentPage } from '../pages/SentPage';

/** Shown for the moment a lazily loaded route takes to arrive. */
function RouteLoading() {
  return (
    <p role="status" className="p-10 text-sm text-muted">
      Loading…
    </p>
  );
}

/**
 * `/` is not a page; it sends a signed-in user to where they land. It is also
 * where the API returns the browser after Slack, with the outcome in the
 * query string, so that much of the address goes along.
 */
function HomeRedirect() {
  const { search } = useLocation();
  return <Navigate to={{ pathname: paths.home, search: onlySlackOutcome(search) }} replace />;
}

/**
 * The route table. See docs/ARCHITECTURE.md, section 8.
 *
 *   /login          for visitors who are not signed in; others are sent on
 *   /scheduled      \
 *   /sent            } inside the shell, with the sidebar
 *   /emails/:id     full page, as the Figma draws it
 *   /compose        full page; its code is fetched when first opened
 *   /               goes to /scheduled, taking Slack's outcome with it
 *   anything else   not found, signed in or not
 *
 * Everything but /login and the not-found page needs a signed-in user
 * (guards.tsx).
 *
 * It is exported as data so that tests can mount it in a memory router and
 * walk the same table the browser does.
 */
export const routes: RouteObject[] = [
  {
    element: <Outlet />,
    errorElement: <RouteErrorPage />,
    hydrateFallbackElement: <RouteLoading />,
    children: [
      {
        element: <RequireAnonymous />,
        children: [{ path: paths.login, element: <LoginPage /> }],
      },
      {
        element: <RequireAuth />,
        children: [
          {
            element: <AppShell />,
            children: [
              { path: paths.scheduled, element: <ScheduledPage /> },
              { path: paths.sent, element: <SentPage /> },
            ],
          },
          { path: '/emails/:id', element: <EmailDetailPage /> },
          {
            path: paths.compose,
            // The editor is the heaviest part of the application and most
            // visits never open it.
            lazy: async () => ({
              Component: (await import('../pages/ComposePage')).ComposePage,
            }),
          },
          { path: '/', element: <HomeRedirect /> },
        ],
      },
      // A tool for comparing the tokens with the Figma. Not in a production build.
      ...(import.meta.env.DEV
        ? [
            {
              path: '/tokens',
              lazy: async () => ({
                Component: (await import('../pages/tokens/TokenSheetPage')).TokenSheetPage,
              }),
            } satisfies RouteObject,
          ]
        : []),
      { path: '*', element: <NotFoundPage /> },
    ],
  },
];

export const createAppRouter = () => createBrowserRouter(routes);
