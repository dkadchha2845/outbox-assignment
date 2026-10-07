import { Link } from 'react-router';
import { paths } from '../lib/paths';

/** Shown for any address the application does not have. */
export function NotFoundPage() {
  return (
    <main className="mx-auto flex min-h-dvh max-w-md flex-col items-center justify-center p-8 text-center">
      <p className="text-label font-medium tracking-wide text-faint uppercase">404</p>
      <h1 className="mt-2 text-title text-ink">Page not found</h1>
      <p className="mt-2 text-sm text-muted">
        There is nothing at this address. It may have been mistyped, or the page may have moved.
      </p>
      <Link
        to={paths.home}
        className="mt-6 inline-flex h-(--size-control) items-center rounded-full border border-primary px-6 text-sm text-primary-strong hover:bg-primary-tint"
      >
        Go to Scheduled
      </Link>
    </main>
  );
}
