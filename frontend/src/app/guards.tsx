import { Navigate, Outlet, useLocation } from 'react-router';
import { useAuth } from '../hooks/useAuth';
import { paths } from '../lib/paths';

/** While it is not yet known who the user is. Neither the page nor the login is shown. */
function CheckingSession() {
  return (
    <main className="flex min-h-dvh items-center justify-center">
      <p role="status" className="text-sm text-muted">
        Loading…
      </p>
    </main>
  );
}

/** The server could not be asked. Not the same as being signed out, and not shown as it. */
function SessionCheckFailed({ retry }: { retry: () => void }) {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col items-center justify-center p-8 text-center">
      {/* The announcement is the message, not the page: a landmark keeps its own role. */}
      <div role="alert">
        <h1 className="text-title text-ink">Can’t reach the server</h1>
        <p className="mt-2 text-sm text-muted">
          We could not check whether you are signed in. Your emails and schedules are not affected.
        </p>
      </div>
      <button
        type="button"
        onClick={retry}
        className="mt-6 inline-flex h-(--size-control) items-center rounded-full border border-primary px-6 text-sm text-primary-strong hover:bg-primary-tint"
      >
        Try again
      </button>
    </main>
  );
}

/**
 * Around every route that needs a signed-in user. This decides what is
 * shown, not what is allowed: the API checks the session on every request,
 * and a visitor who got past this would be shown empty screens and 401s.
 */
export function RequireAuth() {
  const auth = useAuth();
  const location = useLocation();

  if (auth.status === 'loading') return <CheckingSession />;
  if (auth.status === 'error') return <SessionCheckFailed retry={auth.retry} />;
  if (auth.status === 'unauthenticated') {
    // `replace`, so that Back from the login page does not land on a page
    // that sends the visitor straight back to it.
    return <Navigate to={paths.login} replace state={{ from: location.pathname }} />;
  }
  return <Outlet />;
}

/** Around the login page: someone who is signed in has no business there. */
export function RequireAnonymous() {
  const auth = useAuth();

  if (auth.status === 'loading') return <CheckingSession />;
  if (auth.status === 'error') return <SessionCheckFailed retry={auth.retry} />;
  if (auth.status === 'authenticated') return <Navigate to={paths.home} replace />;
  return <Outlet />;
}
