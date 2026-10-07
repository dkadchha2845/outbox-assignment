import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { paths } from '../lib/paths';
import { accessibilityViolations } from './a11y';
import { fakeApi, fakeApiWithSession, jsonResponse, ok, renderApp, type FakeApi } from './app';
import { aDetail, anEmail, aPage, aSender, aSentEmail, aSlackConnection } from './fixtures';

const EMAIL_ID = '0192f3a1-0000-7000-8000-000000000e01';
const failure = (status: number, code: string, message: string) =>
  jsonResponse(status, { success: false, error: { code, message, requestId: 'req-1' } });

/** A backend with something in every list, which a scenario then changes. */
function backend(change?: (server: FakeApi) => void): FakeApi {
  const server = fakeApiWithSession();
  server.on('GET /api/emails/counts', () => ok({ scheduled: 12, sent: 785, failed: 3 }));
  server.on('GET /api/senders', () => ok([aSender()]));
  server.on('GET /api/emails/scheduled', () =>
    jsonResponse(
      200,
      aPage(
        [
          anEmail(),
          anEmail({ status: 'processing' }),
          anEmail({ deferredUntil: '2026-10-06T10:00:00.000Z' }),
        ],
        { total: 60 },
      ),
    ),
  );
  server.on('GET /api/emails/sent', () =>
    jsonResponse(
      200,
      aPage([
        aSentEmail(),
        aSentEmail({
          status: 'failed',
          sentAt: null,
          failedAt: '2026-10-06T09:15:14.000Z',
          failureReason: 'The sender was deactivated.',
        }),
      ]),
    ),
  );
  server.on('GET /api/search/emails', () =>
    jsonResponse(
      200,
      aPage([
        {
          ...anEmail({ subject: 'Acme renewal' }),
          highlights: {
            subject: [
              { text: 'Acme', match: true },
              { text: ' renewal', match: false },
            ],
            body: [
              [
                { text: 'about ', match: false },
                { text: 'Acme', match: true },
              ],
            ],
          },
        },
      ]),
    ),
  );
  server.on(`GET /api/emails/${EMAIL_ID}`, () => ok(aDetail({ id: EMAIL_ID })));
  change?.(server);
  return server;
}

const heading = (name: string) => screen.findByRole('heading', { level: 1, name });
const user = () => userEvent.setup();

/**
 * Every screen, and every state of it that draws something different, with
 * the document checked by axe. A scenario opens the application, waits until
 * the state is on screen, and may open something on top of it.
 */
const scenarios: [name: string, arrive: () => Promise<unknown>][] = [
  [
    'Login',
    async () => {
      fakeApi({ 'GET /api/auth/me': () => failure(401, 'UNAUTHENTICATED', 'x') });
      renderApp(paths.login);
      await heading('Login');
    },
  ],
  [
    'Login, after a refused sign-in',
    async () => {
      fakeApi({ 'GET /api/auth/me': () => failure(401, 'UNAUTHENTICATED', 'x') });
      renderApp(`${paths.login}?error=access_denied`);
      await screen.findByRole('alert');
    },
  ],
  [
    'the server cannot be asked who is signed in',
    async () => {
      fakeApi({ 'GET /api/auth/me': () => failure(503, 'SERVICE_UNAVAILABLE', 'x') });
      renderApp(paths.scheduled);
      await screen.findByRole('heading', { name: 'Can’t reach the server' });
    },
  ],
  [
    'Scheduled, with rows and more than one page',
    async () => {
      backend();
      renderApp(paths.scheduled);
      await screen.findAllByRole('link', { name: 'Meeting follow-up' });
      await screen.findByRole('navigation', { name: /pages/i });
    },
  ],
  [
    'Scheduled, loading',
    async () => {
      backend((server) =>
        server.on('GET /api/emails/scheduled', () => new Promise<Response>(() => {})),
      );
      renderApp(paths.scheduled);
      await heading('Scheduled');
      await screen.findByRole('region', { name: 'Integrations' });
    },
  ],
  [
    'Scheduled, empty',
    async () => {
      backend((server) =>
        server.on('GET /api/emails/scheduled', () => jsonResponse(200, aPage([]))),
      );
      renderApp(paths.scheduled);
      await screen.findByRole('heading', { name: 'Nothing scheduled' });
    },
  ],
  [
    'Scheduled, failed to load',
    async () => {
      backend((server) =>
        server.on('GET /api/emails/scheduled', () =>
          failure(500, 'INTERNAL_ERROR', 'Something went wrong.'),
        ),
      );
      renderApp(paths.scheduled);
      await screen.findByRole('button', { name: 'Retry' });
    },
  ],
  [
    'Sent, with a failed email and the status filter',
    async () => {
      backend();
      renderApp(paths.sent);
      await screen.findByText('Failed', { selector: 'td *' });
    },
  ],
  [
    'a search, with matches marked',
    async () => {
      backend();
      renderApp(`${paths.scheduled}?q=acme`);
      await screen.findAllByText('Acme', { selector: 'mark' });
    },
  ],
  [
    'a search that finds nothing',
    async () => {
      backend((server) => server.on('GET /api/search/emails', () => jsonResponse(200, aPage([]))));
      renderApp(`${paths.sent}?q=nothing`);
      await screen.findByRole('heading', { name: 'No emails match' });
    },
  ],
  [
    'a search while search is unavailable',
    async () => {
      backend((server) =>
        server.on('GET /api/search/emails', () =>
          failure(503, 'SEARCH_UNAVAILABLE', 'Search is temporarily unavailable.'),
        ),
      );
      renderApp(`${paths.scheduled}?q=acme`);
      await screen.findByRole('heading', { name: 'Search is temporarily unavailable' });
    },
  ],
  [
    'the filter popover, open',
    async () => {
      backend();
      renderApp(paths.scheduled);
      await user().click(await screen.findByRole('button', { name: 'Filter' }));
      await screen.findByRole('dialog', { name: 'Filters' });
    },
  ],
  [
    'the account menu, open',
    async () => {
      backend();
      renderApp(paths.scheduled);
      await user().click(await screen.findByRole('button', { name: 'Account menu' }));
      await screen.findByRole('menuitem', { name: 'Sign out' });
    },
  ],
  [
    'Slack connected, with a message that was not delivered',
    async () => {
      backend((server) =>
        server.on('GET /api/slack/status', () =>
          ok(
            aSlackConnection({ lastNotifiedAt: '2026-10-07T10:12:04.000Z', lastError: 'http_503' }),
          ),
        ),
      );
      renderApp(paths.scheduled);
      await screen.findByRole('button', { name: 'Send test message' });
    },
  ],
  [
    'Slack revoked, back from a failed attempt to connect',
    async () => {
      backend((server) =>
        server.on('GET /api/slack/status', () => ok(aSlackConnection({ status: 'revoked' }))),
      );
      renderApp('/?slack=error&reason=access_denied');
      await screen.findByRole('link', { name: 'Reconnect Slack' });
      await screen.findByRole('button', { name: 'Dismiss' });
    },
  ],
  [
    'Slack’s state could not be fetched',
    async () => {
      backend((server) =>
        server.on('GET /api/slack/status', () => failure(500, 'INTERNAL_ERROR', 'x')),
      );
      renderApp(paths.scheduled);
      await screen.findByRole('button', { name: 'Retry checking Slack' });
    },
  ],
  [
    'the Disconnect Slack dialog, open',
    async () => {
      backend((server) => server.on('GET /api/slack/status', () => ok(aSlackConnection())));
      renderApp(paths.scheduled);
      await user().click(await screen.findByRole('button', { name: 'Disconnect' }));
      await screen.findByRole('alertdialog', { name: 'Disconnect Slack?' });
    },
  ],
  [
    'an email in full',
    async () => {
      backend();
      renderApp(paths.email(EMAIL_ID));
      await heading('Re: Project Update');
    },
  ],
  [
    'an email that failed',
    async () => {
      backend((server) =>
        server.on(`GET /api/emails/${EMAIL_ID}`, () =>
          ok(
            aDetail({
              id: EMAIL_ID,
              status: 'failed',
              sentAt: null,
              failedAt: '2026-10-06T09:15:14.000Z',
              failureReason: 'The sender was deactivated.',
              failureCode: 'SENDER_INACTIVE',
              messageId: null,
              previewUrl: null,
            }),
          ),
        ),
      );
      renderApp(paths.email(EMAIL_ID));
      await screen.findAllByText('The sender was deactivated.');
    },
  ],
  [
    'an email that does not exist',
    async () => {
      backend((server) =>
        server.on(`GET /api/emails/${EMAIL_ID}`, () =>
          failure(404, 'NOT_FOUND', 'Email not found.'),
        ),
      );
      renderApp(paths.email(EMAIL_ID));
      await waitFor(() => expect(screen.queryByText('Loading…')).not.toBeInTheDocument());
      await screen.findByRole('link', { name: /scheduled|back/i });
    },
  ],
  [
    'Compose, empty',
    async () => {
      backend();
      renderApp(paths.compose);
      await heading('Compose New Email');
      await screen.findByRole('textbox', { name: /message/i });
    },
  ],
  [
    'Compose, sent with nothing filled in',
    async () => {
      backend();
      renderApp(paths.compose);
      await heading('Compose New Email');
      await user().click(await screen.findByRole('button', { name: 'Send' }));
      await screen.findAllByRole('alert');
    },
  ],
  [
    'Compose, with the Send Later popover open',
    async () => {
      backend();
      renderApp(paths.compose);
      await user().click(await screen.findByRole('button', { name: 'Send later' }));
      await screen.findByRole('dialog', { name: 'Send later' });
    },
  ],
  [
    'Compose, with the sender list open',
    async () => {
      backend();
      renderApp(paths.compose);
      const from = await screen.findByRole('button', { name: /from/i });
      await user().click(from);
      await screen.findAllByRole('menuitemradio');
    },
  ],
  [
    'a page that does not exist',
    async () => {
      backend();
      renderApp('/nowhere');
      await heading('Page not found');
    },
  ],
];

describe('accessibility, by axe', () => {
  it.each(scenarios)('%s', async (_name, arrive) => {
    await arrive();

    expect(await accessibilityViolations()).toEqual([]);
  });

  it('finds a control with no name, so that an empty list means something', async () => {
    backend();
    renderApp(paths.scheduled);
    const refresh = await screen.findByRole('button', { name: 'Refresh' });

    refresh.removeAttribute('aria-label');

    expect(await accessibilityViolations()).toEqual([
      expect.stringMatching(/^button-name \(critical\)/),
    ]);
    // And only that.
    expect(within(document.body).getAllByRole('button').length).toBeGreaterThan(1);
  });
});
