import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LIST_REFRESH_MS } from '../hooks/useEmails';
import { fakeApiWithSession, jsonResponse, ok, renderApp } from '../test/app';
import { anEmail, aPage } from '../test/fixtures';
import type { EmailListItem } from '../types/api';

const LIST = 'GET /api/emails/scheduled';

/** `count` scheduled emails, to a1@…, a2@…, in that order. */
const emails = (count: number, from = 1): EmailListItem[] =>
  Array.from({ length: count }, (_, index) =>
    anEmail({ recipient: `a${from + index}@example.com` }),
  );

/** A backend with `total` scheduled emails, which pages them as the real one does. */
function serverWith(total: number) {
  const server = fakeApiWithSession();
  const pagesAsked: (string | null)[] = [];
  server.on('GET /api/emails/counts', () => ok({ scheduled: total, sent: 0, failed: 0 }));
  server.on(LIST, (_init, query) => {
    pagesAsked.push(query.get('page'));
    const page = Number(query.get('page'));
    const pageSize = Number(query.get('pageSize'));
    const first = (page - 1) * pageSize + 1;
    const count = Math.max(0, Math.min(pageSize, total - first + 1));
    return jsonResponse(200, aPage(emails(count, first), { page, pageSize, total }));
  });
  return { server, pagesAsked };
}

const recipients = () =>
  screen
    .getAllByRole('row')
    .slice(1)
    .map((row) => within(row).getAllByRole('cell')[0]?.textContent);

afterEach(() => vi.useRealTimers());

describe('the Scheduled view', () => {
  it('lists what the API returns, in the API’s order', async () => {
    const { pagesAsked } = serverWith(3);
    renderApp('/scheduled');

    expect(await screen.findByRole('table', { name: 'Scheduled emails' })).toBeInTheDocument();
    expect(recipients()).toEqual([
      'To: a1@example.com',
      'To: a2@example.com',
      'To: a3@example.com',
    ]);
    expect(pagesAsked).toEqual(['1']);
  });

  it('asks the server for one page of 25, and does not page in the browser', async () => {
    const server = fakeApiWithSession();
    let asked: URLSearchParams | undefined;
    server.on(LIST, (_init, query) => {
      asked = query;
      return jsonResponse(200, aPage(emails(25), { total: 60 }));
    });
    renderApp('/scheduled');
    await screen.findByRole('table');

    expect(asked?.get('page')).toBe('1');
    expect(asked?.get('pageSize')).toBe('25');
    expect(recipients()).toHaveLength(25);
  });

  it('has a heading for the page', async () => {
    serverWith(1);
    renderApp('/scheduled');

    expect(await screen.findByRole('heading', { level: 1, name: 'Scheduled' })).toBeInTheDocument();
  });

  it('shows the new time of an email the hourly limit has moved', async () => {
    const server = fakeApiWithSession();
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-06T08:00:00.000Z'));
    server.on(LIST, () =>
      jsonResponse(
        200,
        aPage([
          anEmail({
            scheduledAt: '2026-10-06T09:15:12.000Z',
            deferredUntil: '2026-10-06T10:00:01.000Z',
          }),
        ]),
      ),
    );
    renderApp('/scheduled');

    expect(await screen.findByText('Tue 10:00:01 AM')).toBeInTheDocument();
    expect(screen.getByText('Rescheduled')).toBeInTheDocument();
  });
});

describe('pages of the Scheduled view', () => {
  it('says which emails are shown and of how many', async () => {
    serverWith(60);
    renderApp('/scheduled');

    expect(await screen.findByText('1–25 of 60')).toBeInTheDocument();
  });

  it('goes to the next page by a link that changes the address, and asks the server for it', async () => {
    const { pagesAsked } = serverWith(60);
    const { router } = renderApp('/scheduled');
    const pages = await screen.findByRole('navigation', { name: 'Pages' });

    await userEvent.click(within(pages).getByRole('link', { name: 'Next page' }));

    expect(await screen.findByText('26–50 of 60')).toBeInTheDocument();
    expect(router.state.location.search).toBe('?page=2');
    expect(pagesAsked).toEqual(['1', '2']);
    expect(recipients()[0]).toBe('To: a26@example.com');
  });

  it('shows the last page with the emails that are left', async () => {
    serverWith(60);
    renderApp('/scheduled?page=3');

    expect(await screen.findByText('51–60 of 60')).toBeInTheDocument();
    expect(recipients()).toHaveLength(10);
  });

  it('opens on the page in the address', async () => {
    const { pagesAsked } = serverWith(60);
    renderApp('/scheduled?page=2');

    expect(await screen.findByText('26–50 of 60')).toBeInTheDocument();
    expect(pagesAsked).toEqual(['2']);
  });

  it('goes back to page 1 without leaving a page number in the address', async () => {
    serverWith(60);
    const { router } = renderApp('/scheduled?page=2');
    const pages = await screen.findByRole('navigation', { name: 'Pages' });

    await userEvent.click(within(pages).getByRole('link', { name: 'Previous page' }));

    expect(await screen.findByText('1–25 of 60')).toBeInTheDocument();
    expect(router.state.location.search).toBe('');
  });

  it('offers no step back from the first page and none forward from the last', async () => {
    serverWith(60);
    const { router } = renderApp('/scheduled');
    const pages = await screen.findByRole('navigation', { name: 'Pages' });

    expect(within(pages).queryByRole('link', { name: 'Previous page' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
    expect(within(pages).getByRole('link', { name: 'Next page' })).toHaveAttribute('href');

    await act(() => router.navigate('/scheduled?page=3'));
    await screen.findByText('51–60 of 60');

    expect(within(pages).getByRole('link', { name: 'Next page' })).toHaveAttribute(
      'aria-disabled',
      'true',
    );
  });

  it.each(['abc', '0', '-2', '1.5', ''])('treats ?page=%s as page 1', async (page) => {
    const { pagesAsked } = serverWith(60);
    renderApp(`/scheduled?page=${page}`);

    expect(await screen.findByText('1–25 of 60')).toBeInTheDocument();
    expect(pagesAsked).toEqual(['1']);
  });

  it('shows no page controls for a list that fits on one page', async () => {
    serverWith(25);
    renderApp('/scheduled');
    await screen.findByRole('table');

    expect(screen.queryByRole('navigation', { name: 'Pages' })).not.toBeInTheDocument();
  });

  it('keeps the current page on screen, marked busy, until the next one arrives', async () => {
    const server = fakeApiWithSession();
    let release: () => void = () => {};
    server.on(LIST, (_init, query) => {
      if (query.get('page') === '1') {
        return jsonResponse(200, aPage(emails(25), { page: 1, total: 60 }));
      }
      return new Promise<Response>((resolve) => {
        release = () => resolve(jsonResponse(200, aPage(emails(25, 26), { page: 2, total: 60 })));
      });
    });
    renderApp('/scheduled');
    await userEvent.click(await screen.findByRole('link', { name: 'Next page' }));

    // Page 2 has been asked for and has not arrived.
    await waitFor(() => expect(screen.getByRole('table')).toHaveAttribute('aria-busy', 'true'));
    expect(recipients()[0]).toBe('To: a1@example.com');

    act(() => release());

    await waitFor(() => expect(recipients()[0]).toBe('To: a26@example.com'));
    expect(screen.getByRole('table')).toHaveAttribute('aria-busy', 'false');
  });

  it('steps back to the last page there is when the one asked for no longer exists', async () => {
    // Someone was on page 5; meanwhile the worker sent all but 30.
    const { pagesAsked } = serverWith(30);
    const { router, visited } = renderApp('/scheduled?page=5');

    expect(await screen.findByText('26–30 of 30')).toBeInTheDocument();
    expect(router.state.location.search).toBe('?page=2');
    expect(pagesAsked).toEqual(['5', '2']);
    // Corrected in place: Back does not return to the page that is not there.
    expect(visited).toEqual(['/scheduled']);
    expect(router.state.historyAction).toBe('REPLACE');
  });

  it('steps back to an address with no page number when only one page is left', async () => {
    serverWith(4);
    const { router } = renderApp('/scheduled?page=3');

    await screen.findByRole('table');

    expect(router.state.location.search).toBe('');
    expect(recipients()).toHaveLength(4);
  });
});

describe('keeping the Scheduled view current', () => {
  it('fetches the list and the sidebar count again when Refresh is pressed', async () => {
    const { server } = serverWith(3);
    renderApp('/scheduled');
    await screen.findByRole('table');
    expect(server.count(LIST)).toBe(1);

    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));

    await waitFor(() => expect(server.count(LIST)).toBe(2));
    expect(server.count('GET /api/emails/counts')).toBe(2);
  });

  it('fetches the list again by itself after a short while', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { server } = serverWith(3);
    renderApp('/scheduled');
    await screen.findByRole('table');
    expect(server.count(LIST)).toBe(1);

    await act(() => vi.advanceTimersByTimeAsync(LIST_REFRESH_MS + 100));

    expect(server.count(LIST)).toBe(2);
  });

  it('shows an email that has since been sent no longer, and the count beside "Scheduled" lower', async () => {
    const server = fakeApiWithSession();
    let left = 2;
    server.on('GET /api/emails/counts', () => ok({ scheduled: left, sent: 2 - left, failed: 0 }));
    server.on(LIST, () => jsonResponse(200, aPage(emails(left))));
    renderApp('/scheduled');
    expect(await screen.findByRole('link', { name: /Scheduled\s*2/ })).toBeInTheDocument();
    expect(recipients()).toHaveLength(2);

    left = 1;
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));

    expect(await screen.findByRole('link', { name: /Scheduled\s*1/ })).toBeInTheDocument();
    await waitFor(() => expect(recipients()).toHaveLength(1));
  });
});
