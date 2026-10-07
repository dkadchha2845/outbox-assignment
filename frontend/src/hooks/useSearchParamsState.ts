import { useCallback, useMemo } from 'react';
import { useLocation, useNavigate } from 'react-router';
import type { SentStatus } from '../services/emails';

/** The longest query the search endpoint takes. */
export const MAX_QUERY_LENGTH = 200;

/**
 * What narrows a list, as the address holds it:
 *
 *   ?q=acme&status=failed&senderId=…&from=2026-10-01&to=2026-10-07
 *
 * The address is the state (D-57): a search can be reloaded, bookmarked, sent
 * to someone, and gone back to. Nothing here is kept anywhere else.
 */
export interface ListFilters {
  /** Free text, trimmed. Empty when there is none. */
  q: string;
  /** Sent view only. */
  status: SentStatus | undefined;
  senderId: string | undefined;
  /** A day in the user's own zone, `YYYY-MM-DD`: the first day of the range. */
  from: string | undefined;
  /** The last day of the range, inclusive. */
  to: string | undefined;
}

export type FilterName = keyof ListFilters;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** `2026-10-07`, and a day that exists: not `2026-02-31`. */
function dayOf(value: string | null): string | undefined {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
  const date = new Date(`${value}T00:00:00`);
  if (Number.isNaN(date.getTime())) return undefined;
  // The calendar rolls an impossible day over into the next month. That is not the day asked for.
  return date.getDate() === Number(value.slice(8)) ? value : undefined;
}

/**
 * Reads the filters from a query string. Anything that is not a value the
 * API would take is read as absent, so a mistyped or stale address shows the
 * unfiltered list and not an error.
 */
export function readFilters(search: string): ListFilters {
  const params = new URLSearchParams(search);
  const status = params.get('status');
  const senderId = params.get('senderId');
  return {
    q: (params.get('q') ?? '').trim().slice(0, MAX_QUERY_LENGTH),
    status: status === 'sent' || status === 'failed' ? status : undefined,
    senderId: senderId && UUID.test(senderId) ? senderId : undefined,
    from: dayOf(params.get('from')),
    to: dayOf(params.get('to')),
  };
}

/**
 * The filters in the address, and the two ways to change them. Any change
 * goes back to the first page: page 3 of one search is not page 3 of another.
 */
export function useListFilters() {
  const location = useLocation();
  const navigate = useNavigate();
  const filters = useMemo(() => readFilters(location.search), [location.search]);

  /**
   * Sets some filters and leaves the others. An empty or undefined value
   * removes that filter from the address.
   *
   * @param replace Change the current history entry instead of adding one.
   *   For typing, so that Back leaves the search and does not step through it
   *   letter by letter.
   */
  const set = useCallback(
    (patch: Partial<Record<FilterName, string | undefined>>, { replace = false } = {}) => {
      const params = new URLSearchParams(location.search);
      for (const [name, value] of Object.entries(patch)) {
        if (value === undefined || value === '') params.delete(name);
        else params.set(name, value);
      }
      params.delete('page');
      const search = params.toString();
      void navigate(
        { pathname: location.pathname, search: search ? `?${search}` : '' },
        // The history entry's state (where the user came from) is carried along untouched.
        { replace, state: location.state as unknown },
      );
    },
    [location.pathname, location.search, location.state, navigate],
  );

  return { filters, set };
}
