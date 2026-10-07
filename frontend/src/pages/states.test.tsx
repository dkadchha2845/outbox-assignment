import { screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { paths } from '../lib/paths';
import { fakeApiWithSession, jsonResponse, ok, renderApp, type FakeApi } from '../test/app';
import { aDetail, anEmail, aPage, aSender, aSentEmail } from '../test/fixtures';

/**
 * Every page that shows data, in each of the four states it can be in:
 *
 *   loading     asked, not answered: says so, and shows nothing as if it were known
 *   empty       answered, with nothing: says what would be here, and is not an error
 *   error       not answered: says what failed, in an alert, with a way to try again
 *   populated   answered: shows it
 *
 * Each state has tests of its own that go further, beside the component that
 * draws it. This is the table: one row for a page, one column for a state,
 * so that a page cannot be added, or a state forgotten, without it showing.
 */
const ID = '0192f3a1-0000-7000-8000-000000000e01';
const pending = () => new Promise<Response>(() => {});
const failing = () =>
  jsonResponse(500, {
    success: false,
    error: { code: 'INTERNAL_ERROR', message: 'Something went wrong on our side.' },
  });
const notFound = () =>
  jsonResponse(404, { success: false, error: { code: 'NOT_FOUND', message: 'Email not found.' } });

type Answer = () => Response | Promise<Response>;
interface Page {
  name: string;
  path: string;
  /** The request whose answer the page is waiting for. */
  endpoint: string;
  populated: Answer;
  empty: Answer;
  expect: {
    loading: () => Promise<unknown>;
    empty: () => Promise<unknown>;
    error: () => Promise<unknown>;
    populated: () => Promise<unknown>;
  };
}

const PAGES: Page[] = [
  {
    name: 'Scheduled',
    path: paths.scheduled,
    endpoint: 'GET /api/emails/scheduled',
    populated: () => jsonResponse(200, aPage([anEmail(), anEmail({ subject: 'Second' })])),
    empty: () => jsonResponse(200, aPage([])),
    expect: {
      loading: () => screen.findByText('Loading scheduled emails…'),
      empty: () => screen.findByRole('heading', { name: 'Nothing scheduled' }),
      error: async () =>
        expect(await screen.findByRole('alert')).toHaveTextContent(
          'Could not load scheduled emails',
        ),
      populated: async () => {
        const table = await screen.findByRole('table', { name: 'Scheduled emails' });
        expect(within(table).getAllByRole('row')).toHaveLength(3);
      },
    },
  },
  {
    name: 'Sent',
    path: paths.sent,
    endpoint: 'GET /api/emails/sent',
    populated: () => jsonResponse(200, aPage([aSentEmail()])),
    empty: () => jsonResponse(200, aPage([])),
    expect: {
      loading: () => screen.findByText('Loading sent and failed emails…'),
      empty: () => screen.findByRole('heading', { name: 'Nothing sent yet' }),
      error: async () =>
        expect(await screen.findByRole('alert')).toHaveTextContent(
          'Could not load sent and failed emails',
        ),
      populated: async () => {
        const table = await screen.findByRole('table', { name: 'Sent and failed emails' });
        expect(within(table).getByRole('link', { name: 'Re: Project Update' })).toBeInTheDocument();
      },
    },
  },
  {
    name: 'an email',
    path: paths.email(ID),
    endpoint: `GET /api/emails/${ID}`,
    populated: () => ok(aDetail({ id: ID })),
    // The one page whose "nothing" is that the thing itself is not there.
    empty: notFound,
    expect: {
      loading: () => screen.findByText('Loading the email…'),
      empty: () => screen.findByRole('heading', { name: 'This email does not exist' }),
      error: async () =>
        expect(await screen.findByRole('alert')).toHaveTextContent('Could not load this email'),
      populated: () => screen.findByRole('heading', { level: 1, name: 'Re: Project Update' }),
    },
  },
  {
    name: 'Compose',
    path: paths.compose,
    endpoint: 'GET /api/senders',
    populated: () => ok([aSender()]),
    // A user with no sender yet: the form is there, and the first thing to do is to add one.
    empty: () => ok([]),
    expect: {
      loading: () => screen.findByText('Loading the form…'),
      empty: async () =>
        expect(await screen.findByRole('button', { name: /^From/ })).toHaveAccessibleName(
          'From Choose a sender',
        ),
      error: async () =>
        expect(await screen.findByRole('alert')).toHaveTextContent('Could not load your senders'),
      populated: async () =>
        expect(await screen.findByRole('button', { name: /^From/ })).toHaveTextContent(
          'maud.kessler@ethereal.email',
        ),
    },
  },
];

const open = (page: Page, answer: Answer): FakeApi => {
  const server = fakeApiWithSession();
  server.on('GET /api/emails/counts', () => ok({ scheduled: 2, sent: 1, failed: 0 }));
  server.on('GET /api/senders', () => ok([aSender()]));
  server.on(page.endpoint, answer);
  renderApp(page.path);
  return server;
};

describe.each(PAGES)('$name', (page) => {
  it('loading: says that it is loading, and shows neither data nor an error', async () => {
    open(page, pending);

    await page.expect.loading();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('empty: says so, which is not an error', async () => {
    open(page, page.empty);

    await page.expect.empty();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });

  it('error: says what could not be loaded, in an alert, and offers to try again', async () => {
    const server = open(page, failing);

    await page.expect.error();
    expect(screen.getByRole('button', { name: 'Retry' })).toBeInTheDocument();
    // A failure that could pass was tried again before it was shown.
    expect(server.count(page.endpoint)).toBe(3);
  });

  it('populated: shows what the server sent, with no alert', async () => {
    open(page, page.populated);

    await page.expect.populated();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});
