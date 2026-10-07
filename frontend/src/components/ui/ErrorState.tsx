import { TriangleAlert } from 'lucide-react';
import { ApiError } from '../../services/api';

/**
 * What to tell the user about a failure. The API's messages are written for
 * users and are shown as they are; anything else (a bug in this application)
 * gets a general sentence, never its own text.
 */
export function messageOf(error: unknown): string {
  return error instanceof ApiError ? error.message : 'Something went wrong. Please try again.';
}

/**
 * A request failed and there is nothing older to show in its place. Says
 * what happened in the server's words, offers the request again, and gives
 * the request's ID, which is what finds it in the server's logs.
 */
export function ErrorState({
  title,
  error,
  onRetry,
  secondary,
}: {
  title: string;
  error: unknown;
  /** Asks again. The caller shows its loading state while the answer is on its way. */
  onRetry: () => void;
  /** A way out that does not depend on what failed, beside Retry: leaving a search for its list. */
  secondary?: { label: string; onClick: () => void } | undefined;
}) {
  const requestId = error instanceof ApiError ? error.requestId : null;

  return (
    <div
      role="alert"
      className="mx-auto flex max-w-sm flex-col items-center px-6 py-20 text-center"
    >
      <span className="flex size-12 items-center justify-center rounded-full bg-danger-tint text-danger">
        <TriangleAlert className="size-5" aria-hidden />
      </span>
      <h2 className="mt-4 text-base font-semibold text-ink">{title}</h2>
      <p className="mt-1 text-sm text-muted">{messageOf(error)}</p>
      <div className="mt-5 flex items-center gap-2">
        {secondary ? (
          <button
            type="button"
            onClick={secondary.onClick}
            className="inline-flex h-(--size-control) items-center rounded-full px-4 text-sm text-ink transition-colors hover:bg-surface"
          >
            {secondary.label}
          </button>
        ) : null}
        <button
          type="button"
          onClick={onRetry}
          className="inline-flex h-(--size-control) items-center rounded-full border border-primary px-6 text-sm text-primary transition-colors hover:bg-primary-tint"
        >
          Retry
        </button>
      </div>
      {requestId ? (
        <p className="mt-4 text-2xs text-muted">
          Request ID: <span className="select-all">{requestId}</span>
        </p>
      ) : null}
    </div>
  );
}
