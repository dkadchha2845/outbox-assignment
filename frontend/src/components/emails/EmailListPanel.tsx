import type { UseQueryResult } from '@tanstack/react-query';
import { useEffect, type ReactNode } from 'react';
import { useLocation, useNavigate } from 'react-router';
import type { EmailPage } from '../../services/emails';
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
  onClearSearch,
  isSearch = false,
}: {
  view: EmailView;
  /** Names the table for assistive technology: "Scheduled emails". */
  caption: string;
  query: UseQueryResult<EmailPage>;
  /** Shown when the list has no emails at all. */
  empty: ReactNode;
  onClearSearch?: () => void;
  isSearch?: boolean;
}) {
  const { data } = query;
  const pastTheEnd = useStepBackFromPastTheEnd(data, query.isPlaceholderData);

  if (data === undefined) {
    const isSearchError =
      query.error &&
      typeof query.error === 'object' &&
      'code' in query.error &&
      query.error.code === 'SEARCH_UNAVAILABLE';

    return query.isError ? (
      <ErrorState
        title={
          isSearchError
            ? 'Search is temporarily unavailable'
            : `Could not load ${caption.toLowerCase()}`
        }
        error={query.error}
        onRetry={() => void query.refetch()}
        {...(isSearchError && onClearSearch ? { onClearSearch } : {})}
      />
    ) : (
      <EmailListSkeleton view={view} caption={caption} />
    );
  }

  // Until the page that does exist arrives, there is nothing true to show.
  if (pastTheEnd) return null;
  if (data.meta.total === 0) {
    return isSearch ? (
      <div className="flex flex-col items-center justify-center py-20 text-center">
        <p className="text-sm text-ink font-semibold">No results found</p>
        <p className="mt-1 text-sm text-muted">We couldn't find any emails matching your search.</p>
        {onClearSearch ? (
          <button
            type="button"
            onClick={onClearSearch}
            className="mt-5 h-(--size-control) rounded-full border border-divider px-6 text-sm text-ink transition-colors hover:bg-surface"
          >
            Clear Search
          </button>
        ) : null}
      </div>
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
