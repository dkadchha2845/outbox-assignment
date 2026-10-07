import { useLocation } from 'react-router';
import { ComposeForm } from '../components/compose/ComposeForm';
import { PAGE_COLUMN, PageHeader } from '../components/layout/PageHeader';
import { ErrorState } from '../components/ui/ErrorState';
import { Skeleton } from '../components/ui/Skeleton';
import { useSenders } from '../hooks/useSenders';
import { paths } from '../lib/paths';

/** Where the back arrow goes: the list the user came from, if they came from one. */
function useBackTarget(): string {
  const state: unknown = useLocation().state;
  const from = (state as { from?: unknown } | null)?.from;
  return typeof from === 'string' && /^\/(?!\/)/.test(from) ? from : paths.home;
}

/**
 * "Compose New Email": a page of its own, without the sidebar, as the Figma
 * draws it. The form needs the user's senders before it can start, because
 * the sender decides the limits the form checks against, so they are fetched
 * first and the form is mounted once they are here.
 */
export function ComposePage() {
  const senders = useSenders();
  const back = useBackTarget();

  if (senders.data) return <ComposeForm senders={senders.data} back={back} />;

  return (
    <div className="min-h-dvh">
      <PageHeader back={back} title="Compose New Email" />
      <main className={`mt-5 ${PAGE_COLUMN}`}>
        {senders.isError ? (
          <ErrorState
            title="Could not load your senders"
            error={senders.error}
            onRetry={() => void senders.refetch()}
          />
        ) : (
          <div role="status">
            <span className="sr-only">Loading the form…</span>
            <div aria-hidden className="space-y-6">
              <Skeleton className="h-[2.375rem] w-72 rounded-sm" />
              <Skeleton className="h-3 w-2/5" />
              <Skeleton className="h-3 w-1/4" />
              <Skeleton className="h-64 w-full rounded-lg" />
            </div>
          </div>
        )}
      </main>
    </div>
  );
}
