import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { readFilters } from '../../hooks/useSearchParamsState';
import { fakeApiWithSession, jsonResponse, ok, renderApp } from '../../test/app';
import { aPage } from '../../test/fixtures';
import { SEARCH_DEBOUNCE_MS } from './SearchField';

function server() {
  const api = fakeApiWithSession();
  api.on('GET /api/emails/counts', () => ok({ scheduled: 0, sent: 0, failed: 0 }));
  api.on('GET /api/emails/scheduled', () => jsonResponse(200, aPage([])));
  api.on('GET /api/emails/sent', () => jsonResponse(200, aPage([])));
  api.on('GET /api/search/emails', () => jsonResponse(200, aPage([])));
  return api;
}
async function open(path = '/scheduled') {
  server();
  const app = renderApp(path);
  const field = await screen.findByRole('searchbox');
  return { field, ...app };
}
const search = (router: { state: { location: { search: string } } }) =>
  router.state.location.search;
/** Lets `ms` of the debounce's time pass. */
const wait = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

afterEach(() => vi.useRealTimers());

describe('typing in the search field', () => {
  it('writes the query to the address once the typing has stopped for a moment, and not before', async () => {
    const { field, router } = await open();
    vi.useFakeTimers({ shouldAdvanceTime: true });

    fireEvent.change(field, { target: { value: 'acme' } });
    await wait(SEARCH_DEBOUNCE_MS - 50);
    expect(search(router)).toBe('');

    await wait(60);
    expect(search(router)).toBe('?q=acme');
  });

  it('makes one search of a word, not one for each letter', async () => {
    const { field, router } = await open();
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const seen: string[] = [];
    router.subscribe((state) => seen.push(state.location.search));

    for (const typed of ['a', 'ac', 'acm', 'acme']) {
      fireEvent.change(field, { target: { value: typed } });
      await wait(100);
    }
    await wait(SEARCH_DEBOUNCE_MS);

    expect(seen).toEqual(['?q=acme']);
  });

  it('replaces the history entry, so that Back leaves the search in one step', async () => {
    const { router } = await open('/sent');
    await act(() => router.navigate('/scheduled'));
    const field = await screen.findByRole('searchbox', { name: 'Search scheduled emails' });
    vi.useFakeTimers({ shouldAdvanceTime: true });

    fireEvent.change(field, { target: { value: 'ac' } });
    await wait(SEARCH_DEBOUNCE_MS);
    fireEvent.change(field, { target: { value: 'acme' } });
    await wait(SEARCH_DEBOUNCE_MS);
    expect(search(router)).toBe('?q=acme');

    await act(() => router.navigate(-1));

    expect(router.state.location.pathname).toBe('/sent');
  });

  it('writes at once on Enter', async () => {
    const { field, router } = await open();

    await userEvent.type(field, 'invoice{Enter}');

    expect(search(router)).toBe('?q=invoice');
  });

  it('writes the query without the spaces around it, and keeps them in the field while typing', async () => {
    const { field, router } = await open();

    await userEvent.type(field, '  follow up {Enter}');

    expect(search(router)).toBe('?q=follow+up');
    expect(field).toHaveValue('  follow up ');
  });

  it('does not search for spaces alone', async () => {
    const { field, router } = await open();

    await userEvent.type(field, '   {Enter}');

    expect(search(router)).toBe('');
  });

  it('goes back to the first page of results when the query changes', async () => {
    const { field, router } = await open('/scheduled?q=acme&page=3');

    await userEvent.type(field, ' corp{Enter}');

    expect(search(router)).toBe('?q=acme+corp');
  });

  it('keeps the other filters when the query changes', async () => {
    const { field, router } = await open('/sent?status=failed');

    await userEvent.type(field, 'acme{Enter}');

    expect(search(router)).toBe('?status=failed&q=acme');
  });

  it('takes no more than the 200 characters the server does', async () => {
    const { field } = await open();

    expect(field).toHaveAttribute('maxlength', '200');
  });
});

describe('a query in the address', () => {
  it('is in the field after a reload', async () => {
    const { field } = await open('/scheduled?q=meeting+follow-up');

    expect(field).toHaveValue('meeting follow-up');
  });

  it('follows the address when it is changed from elsewhere, such as by Back', async () => {
    const { field, router } = await open('/scheduled?q=acme');

    await act(() => router.navigate('/scheduled?q=globex'));
    expect(field).toHaveValue('globex');

    await act(() => router.navigate('/scheduled'));
    expect(field).toHaveValue('');
  });

  it('goes with the user to the other view', async () => {
    const { router } = await open('/scheduled?q=acme&page=2');
    const sidebar = screen.getByRole('complementary', { name: 'Sidebar' });

    expect(within(sidebar).getByRole('link', { name: /^Sent/ })).toHaveAttribute(
      'href',
      '/sent?q=acme',
    );
    await userEvent.click(within(sidebar).getByRole('link', { name: /^Sent/ }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/sent'));
    expect(screen.getByRole('searchbox', { name: 'Search sent emails' })).toHaveValue('acme');
    // And the entry for the view it is in is still the one marked.
    expect(within(sidebar).getByRole('link', { name: /^Sent/ })).toHaveAttribute(
      'aria-current',
      'page',
    );
  });
});

describe('clearing the search', () => {
  it('has a button for it only when there is something to clear', async () => {
    const { field } = await open();
    expect(screen.queryByRole('button', { name: 'Clear search' })).not.toBeInTheDocument();

    await userEvent.type(field, 'a');

    expect(screen.getByRole('button', { name: 'Clear search' })).toBeInTheDocument();
  });

  it('empties the field and the address at once, and leaves the cursor in the field', async () => {
    const { field, router } = await open('/scheduled?q=acme&page=2');

    await userEvent.click(screen.getByRole('button', { name: 'Clear search' }));

    expect(field).toHaveValue('');
    expect(search(router)).toBe('');
    expect(field).toHaveFocus();
  });

  it('happens on Escape too', async () => {
    const { field, router } = await open('/scheduled?q=acme');

    await userEvent.type(field, '{Escape}');

    expect(field).toHaveValue('');
    expect(search(router)).toBe('');
  });

  it('removes the query when the text is deleted by hand', async () => {
    const { field, router } = await open('/scheduled?q=acme');
    vi.useFakeTimers({ shouldAdvanceTime: true });

    fireEvent.change(field, { target: { value: '' } });
    await wait(SEARCH_DEBOUNCE_MS + 10);

    expect(search(router)).toBe('');
  });
});

describe('readFilters', () => {
  it('reads every filter from an address', () => {
    expect(
      readFilters(
        '?q=acme&status=failed&senderId=0192f3a1-0000-7000-8000-0000000000aa&from=2026-10-01&to=2026-10-07',
      ),
    ).toEqual({
      q: 'acme',
      status: 'failed',
      senderId: '0192f3a1-0000-7000-8000-0000000000aa',
      from: '2026-10-01',
      to: '2026-10-07',
    });
  });

  it('reads an address with none as no filters', () => {
    expect(readFilters('')).toEqual({
      q: '',
      status: undefined,
      senderId: undefined,
      from: undefined,
      to: undefined,
    });
  });

  it.each([
    ['status=exploded', 'status'],
    ['status=scheduled', 'status'],
    ['senderId=1%20OR%201=1', 'senderId'],
    ['senderId=', 'senderId'],
    ['from=yesterday', 'from'],
    ['from=2026-13-01', 'from'],
    ['to=2026-02-31', 'to'],
    ['to=2026-10-07T10:00', 'to'],
  ] as const)('reads %s as no filter at all', (search, name) => {
    expect(readFilters(`?${search}`)[name]).toBeUndefined();
  });

  it('trims the query and cuts it to what the server takes', () => {
    expect(readFilters('?q=%20%20acme%20').q).toBe('acme');
    expect(readFilters(`?q=${'a'.repeat(500)}`).q).toHaveLength(200);
  });
});
