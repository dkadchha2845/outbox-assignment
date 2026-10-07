import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { paths } from '../../lib/paths';
import { fakeApiWithSession, jsonResponse, ok, renderApp } from '../../test/app';
import { anEmail, aPage, aSentEmail } from '../../test/fixtures';

type Answer = () => Response | Promise<Response>;

/** The application at an address, signed in, with a list behind the search. */
const open = async (path: string, search: Answer) => {
  const server = fakeApiWithSession();
  const asked: URLSearchParams[] = [];
  server.on('GET /api/emails/counts', () => ok({ scheduled: 2, sent: 5, failed: 1 }));
  server.on('GET /api/emails/scheduled', () =>
    jsonResponse(200, aPage([anEmail({ subject: 'From the list' })])),
  );
  server.on('GET /api/emails/sent', () =>
    jsonResponse(200, aPage([aSentEmail({ subject: 'From the list' })])),
  );
  server.on('GET /api/search/emails', (_init, query) => {
    asked.push(query);
    return search();
  });
  const app = renderApp(path);
  await screen.findByRole('searchbox');
  return { server, asked, user: userEvent.setup(), ...app };
};

const down: Answer = () =>
  jsonResponse(503, {
    success: false,
    error: {
      code: 'SEARCH_UNAVAILABLE',
      message: 'Search is temporarily unavailable. Your emails are not affected.',
      requestId: 'req-7',
    },
  });
const nothing: Answer = () => jsonResponse(200, aPage([]));

describe('search results', () => {
  it('are asked for within the view’s own statuses', async () => {
    const scheduled = await open(`${paths.scheduled}?q=acme`, nothing);
    await waitFor(() => expect(scheduled.asked).toHaveLength(1));
    expect(scheduled.asked[0]?.get('status')).toBe('scheduled,processing');
    expect(scheduled.asked[0]?.get('q')).toBe('acme');
    scheduled.unmount();

    const sent = await open(`${paths.sent}?q=acme`, nothing);
    await waitFor(() => expect(sent.asked).toHaveLength(1));
    expect(sent.asked[0]?.get('status')).toBe('sent,failed');
    sent.unmount();

    const failed = await open(`${paths.sent}?q=acme&status=failed`, nothing);
    await waitFor(() => expect(failed.asked).toHaveLength(1));
    expect(failed.asked[0]?.get('status')).toBe('failed');
  });

  it('mark the words that matched, in the subject and in the excerpts of the body', async () => {
    await open(`${paths.scheduled}?q=acme`, () =>
      jsonResponse(
        200,
        aPage([
          {
            ...anEmail({ subject: 'Acme renewal', preview: 'not shown when there are excerpts' }),
            highlights: {
              subject: [
                { text: 'Acme', match: true },
                { text: ' renewal', match: false },
              ],
              body: [
                [
                  { text: 'the ', match: false },
                  { text: 'Acme', match: true },
                  { text: ' contract', match: false },
                ],
                [{ text: 'acme', match: true }],
              ],
            },
          },
        ]),
      ),
    );

    const row = (await screen.findAllByText('Acme', { selector: 'mark' }))[0]?.closest('tr');
    if (!row) throw new Error('no row');
    expect(within(row).getAllByText(/^acme$/i, { selector: 'mark' })).toHaveLength(3);
    expect(row).toHaveTextContent('Acme renewal - the Acme contract … acme');
    expect(row).not.toHaveTextContent('not shown when there are excerpts');
    // The subject is still the link to the email.
    expect(within(row).getByRole('link')).toHaveTextContent('Acme renewal');
  });

  it('show what the email contains as text, whatever it looks like', async () => {
    const hostile = '<img src=x onerror="window.pwned = true"><b>bold</b>';
    await open(`${paths.scheduled}?q=img`, () =>
      jsonResponse(
        200,
        aPage([
          {
            ...anEmail({ subject: hostile }),
            highlights: {
              subject: [{ text: hostile, match: true }],
              body: [[{ text: hostile, match: false }]],
            },
          },
        ]),
      ),
    );

    const mark = await screen.findByText(hostile, { selector: 'mark' });
    expect(mark.closest('tr')?.querySelector('img, b')).toBeNull();
    expect((window as { pwned?: boolean }).pwned).toBeUndefined();
  });

  it('show the plain subject and preview where the server sent no highlights', async () => {
    await open(`${paths.scheduled}?senderId=0192f3a1-0000-7000-8000-0000000000aa`, () =>
      jsonResponse(200, aPage([{ ...anEmail(), highlights: {} }])),
    );

    expect(await screen.findByRole('link', { name: 'Meeting follow-up' })).toBeInTheDocument();
    expect(screen.getByText(/Hi John, just wanted to follow up/)).toBeInTheDocument();
    expect(document.querySelector('mark')).toBeNull();
  });
});

describe('a search that matches nothing', () => {
  it('says so, as an empty state and not as an error, without repeating the query', async () => {
    await open(`${paths.scheduled}?q=Call+0800+123+now`, nothing);

    expect(await screen.findByRole('heading', { name: 'No emails match' })).toBeInTheDocument();
    expect(
      screen.getByText('Nothing in scheduled emails matches the search and filters above.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    // The query is in the search field, where the user put it, and nowhere in a sentence of ours.
    expect(screen.getByRole('searchbox')).toHaveValue('Call 0800 123 now');
    expect(screen.getByRole('main')).not.toHaveTextContent(/0800/);
    // Not the view's own empty state, which would say there are no emails at all.
    expect(screen.queryByText('Nothing scheduled')).not.toBeInTheDocument();
  });

  it('with filters set, the way out is named for both, removes both, keeps the status, and shows the list', async () => {
    const { user, router, server } = await open(
      `${paths.sent}?q=acme&status=sent&senderId=0192f3a1-0000-7000-8000-0000000000aa&from=2026-10-01&to=2026-10-07`,
      nothing,
    );

    await user.click(await screen.findByRole('button', { name: 'Clear search and filters' }));

    expect(await screen.findByRole('link', { name: 'From the list' })).toBeInTheDocument();
    expect(router.state.location.search).toBe('?status=sent');
    expect(server.count('GET /api/emails/sent')).toBe(1);
    expect(screen.getByRole('searchbox')).toHaveValue('');
  });

  it('is not what a list with nothing in it says', async () => {
    const server = fakeApiWithSession();
    server.on('GET /api/emails/scheduled', () => jsonResponse(200, aPage([])));
    renderApp(paths.scheduled);

    expect(await screen.findByRole('heading', { name: 'Nothing scheduled' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^Clear search/ })).not.toBeInTheDocument();
  });

  it('with only a query, the way out is "Clear search", as the cross in the field is', async () => {
    const { user, router } = await open(`${paths.scheduled}?q=acme`, nothing);
    const heading = await screen.findByRole('heading', { name: 'No emails match' });
    const state = heading.parentElement as HTMLElement;

    await user.click(within(state).getByRole('button', { name: 'Clear search' }));

    expect(await screen.findByRole('link', { name: 'From the list' })).toBeInTheDocument();
    expect(router.state.location.search).toBe('');
  });
});

describe('a search while search is unavailable', () => {
  it('says that search is unavailable, in the server’s words, with its request ID', async () => {
    const { asked } = await open(`${paths.scheduled}?q=acme`, down);

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByRole('heading')).toHaveTextContent(
      'Search is temporarily unavailable',
    );
    expect(alert).toHaveTextContent('Your emails are not affected.');
    expect(alert).toHaveTextContent('Request ID: req-7');
    // It could pass, so it was tried again before being shown.
    expect(asked).toHaveLength(3);
  });

  it('Retry asks again, and shows the results when search is back', async () => {
    let up = false;
    const { user } = await open(`${paths.scheduled}?q=acme`, () =>
      up
        ? jsonResponse(200, aPage([{ ...anEmail({ subject: 'Found' }), highlights: {} }]))
        : down(),
    );
    const alert = await screen.findByRole('alert');

    up = true;
    await user.click(within(alert).getByRole('button', { name: 'Retry' }));

    expect(await screen.findByRole('link', { name: 'Found' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('Clear search leaves it for the list, which does not need search at all', async () => {
    const { user, router, server } = await open(`${paths.scheduled}?q=acme`, down);

    // Not the cross in the search field, which has the same name and, here, the same effect.
    const alert = await screen.findByRole('alert');
    await user.click(within(alert).getByRole('button', { name: 'Clear search' }));

    expect(await screen.findByRole('link', { name: 'From the list' })).toBeInTheDocument();
    expect(router.state.location.search).toBe('');
    expect(server.count('GET /api/emails/scheduled')).toBe(1);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('a list that fails for another reason is not called a search failure, and offers no "Clear search"', async () => {
    const server = fakeApiWithSession();
    server.on('GET /api/emails/scheduled', () =>
      jsonResponse(500, {
        success: false,
        error: { code: 'INTERNAL_ERROR', message: 'Something went wrong on our side.' },
      }),
    );
    renderApp(paths.scheduled);

    const alert = await screen.findByRole('alert');
    expect(within(alert).getByRole('heading')).toHaveTextContent('Could not load scheduled emails');
    expect(within(alert).queryByRole('button', { name: 'Clear search' })).not.toBeInTheDocument();
  });
});
