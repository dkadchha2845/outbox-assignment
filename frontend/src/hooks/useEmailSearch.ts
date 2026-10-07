import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { useCallback } from 'react';
import type { EmailPage } from '../services/emails';
import { searchEmails, type SearchEmailsParams } from '../services/search';
import { emailKeys } from './useEmailCounts';
import { PAGE_SIZE } from './useEmails';
import { useListFilters } from './useSearchParamsState';

/**
 * One page of search results, in the shape of a list page so that the same
 * panel draws both. A result is a list item with its highlights added.
 */
export function useEmailSearch(params: SearchEmailsParams, { enabled = true } = {}) {
  return useQuery({
    queryKey: emailKeys.search(params),
    queryFn: ({ signal }): Promise<EmailPage> => searchEmails(params, { signal }),
    // While the next answer is on its way, the current one stays on screen.
    placeholderData: keepPreviousData,
    enabled,
  });
}

/** A search that stands in for a view's list, and the way out of it. */
export interface ViewSearch {
  /** What the way out is called: it says whether filters go too. */
  label: string;
  /** Removes the query and the filters from the address, leaving the view's own list. */
  clear: () => void;
}

/**
 * A view's search: what the address asks for (a query, a sender, a range of
 * days), within the statuses the view shows. While the address asks for
 * nothing, `search` is undefined and the search endpoint is left alone: the
 * view's list does not depend on Elasticsearch.
 *
 * @param status The view's statuses, as the search endpoint takes them: `sent,failed`.
 */
export function useViewSearch(status: string, page: number) {
  const { filters, set } = useListFilters();
  const filtered = Boolean(filters.senderId || filters.from || filters.to);
  const active = filters.q !== '' || filtered;

  const query = useEmailSearch(
    { ...filters, status, page, pageSize: PAGE_SIZE },
    { enabled: active },
  );
  const clear = useCallback(
    () => set({ q: '', senderId: '', from: '', to: '' }, { replace: true }),
    [set],
  );
  const search: ViewSearch | undefined = active
    ? { label: filtered ? 'Clear search and filters' : 'Clear search', clear }
    : undefined;

  return { query, search };
}
