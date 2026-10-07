import { isRouteErrorResponse, useRouteError } from 'react-router';

/**
 * Shown when a route throws while rendering or loading: a bug, or a chunk
 * that could not be fetched. It says that something went wrong and offers the
 * one thing that usually helps. The error itself is not shown to the user.
 */
export function RouteErrorPage() {
  const error = useRouteError();
  const notFound = isRouteErrorResponse(error) && error.status === 404;

  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col items-center justify-center p-8 text-center">
      {/* The announcement is the message, not the page: a landmark keeps its own role. */}
      <div role="alert">
        <h1 className="text-title text-ink">
          {notFound ? 'Page not found' : 'Something went wrong'}
        </h1>
        <p className="mt-2 text-sm text-muted">
          {notFound
            ? 'There is nothing at this address.'
            : 'This page could not be shown. Your emails are not affected. Reloading usually fixes it.'}
        </p>
      </div>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="mt-6 inline-flex h-(--size-control) items-center rounded-full border border-primary px-6 text-sm text-primary-strong hover:bg-primary-tint"
      >
        Reload
      </button>
    </main>
  );
}
