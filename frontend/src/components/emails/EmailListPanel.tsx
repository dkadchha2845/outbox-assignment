import type { UseQueryResult } from '@tanstack/react-query';
import { SearchX } from 'lucide-react';
import { useEffect, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router';
import type { EmailPage } from '../../services/emails';
import type { ViewSearch } from '../../hooks/useEmailSearch';
import { ApiError } from '../../services/api';
import { EmptyState } from '../ui/EmptyState';
import { ErrorState } from '../ui/ErrorState';
import { EmailList } from './EmailList';
import { EmailListSkeleton } from './EmailListSkeleton';
import type { EmailView } from './EmailRow';
import { Pagination } from './Pagination';

/**
 * A page number past the end, which happens honestly: someone is on page 3
 * of Scheduled while the worker sends, and page 3 stops existing. The address
 * is corrected to the last page there is, without adding to the history.
 */
function useStepBackFromPastTheEnd(data: EmailPage | undefined, isPlaceholder: boolean) {
  const navigate = useNavigate();
  const location = useLocation();
  const lastPage = data ? Math.max(1, data.meta.totalPages) : null;
  const pastTheEnd = data !== undefined && lastPage !== null && data.meta.page > lastPage;
  // Once the address is corrected, the answer for the old one is still held
  // as a placeholder until the right page arrives. It must not correct twice.
  const correct = pastTheEnd && !isPlaceholder;

  useEffect(() => {
    if (!correct || lastPage === null) return;
    const search = new URLSearchParams(location.search);
    if (lastPage === 1) search.delete('page');
    else search.set('page', String(lastPage));
    const query = search.toString();
    void navigate(`${location.pathname}${query ? `?${query}` : ''}`, { replace: true });
  }, [correct, lastPage, location.pathname, location.search, navigate]);

  return pastTheEnd;
}

/**
 * What both mail views show under the top bar: one page of a list, in
 * whichever state it is in. The views differ in the query they pass and in
 * what they say when there is nothing to list.
 */
export function EmailListPanel({
  view,
  caption,
  query,
  empty,
  search,
}: {
  view: EmailView;
  /** Names the table for assistive technology: "Scheduled emails". */
  caption: string;
  query: UseQueryResult<EmailPage>;
  /** Shown when the list has no emails at all. */
  empty: ReactNode;
  /** Given when `query` is a search standing in for the list: its "nothing" means "no match". */
  search?: ViewSearch | undefined;
}) {
  const { data } = query;
  const pastTheEnd = useStepBackFromPastTheEnd(data, query.isPlaceholderData);

  if (data === undefined) {
    // Elasticsearch is down. That is a failure of the search, not of the list.
    const searchIsDown =
      query.error instanceof ApiError && query.error.code === 'SEARCH_UNAVAILABLE';

    return query.isError ? (
      <ErrorState
        title={
          searchIsDown
            ? 'Search is temporarily unavailable'
            : `Could not load ${caption.toLowerCase()}`
        }
        error={query.error}
        onRetry={() => void query.refetch()}
        secondary={search ? { label: search.label, onClick: search.clear } : undefined}
      />
    ) : (
      <EmailListSkeleton view={view} caption={caption} />
    );
  }

  // Until the page that does exist arrives, there is nothing true to show.
  if (pastTheEnd) return null;
  if (data.meta.total === 0) {
    // "Nothing here" and "nothing like that here" are different answers. The
    // query is not repeated in the message: it is in the search field, and
    // words taken from the address are never written into a sentence of ours.
    return search ? (
      <EmptyState
        icon={SearchX}
        title="No emails match"
        action={{ label: search.label, onClick: search.clear }}
      >
        Nothing in {caption.toLowerCase()} matches the search and filters above.
      </EmptyState>
    ) : (
      <>{empty}</>
    );
  }

  return (
    <>
      {query.isError ? (
        // The rows below are from the last answer that did arrive. They stay:
        // an old list is more use than none, as long as it says that it is old.
        <p role="alert" className="mb-2 ml-4 flex items-center gap-3 text-xs text-danger">
          Could not refresh this list. It may be out of date.
          <button
            type="button"
            onClick={() => void query.refetch()}
            disabled={query.isFetching}
            className="rounded-sm font-semibold underline disabled:opacity-60"
          >
            {query.isFetching ? 'Trying again…' : 'Retry'}
          </button>
        </p>
      ) : null}
      <EmailList view={view} caption={caption} emails={data.items} busy={query.isPlaceholderData} />
      {data.meta.totalPages > 1 ? <Pagination meta={data.meta} shown={data.items.length} /> : null}
    </>
  );
}
