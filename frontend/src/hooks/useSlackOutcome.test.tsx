import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { paths } from '../lib/paths';
import { fakeApiWithSession, jsonResponse, ok, renderApp, SLACK_NOT_CONNECTED } from '../test/app';
import { aSlackConnection } from '../test/fixtures';
import type { SlackStatus } from '../types/api';

/** The application, signed in, arriving at `path` as the API's redirect leaves it. */
const arrive = async (
  path: string,
  status: SlackStatus | (() => Response) = SLACK_NOT_CONNECTED,
  options?: { strict?: boolean },
) => {
  const server = fakeApiWithSession();
  server.on('GET /api/emails/counts', () => ok({ scheduled: 12, sent: 785, failed: 0 }));
  server.on('GET /api/slack/status', typeof status === 'function' ? status : () => ok(status));
  const app = renderApp(path, options);
  const section = await screen.findByRole('region', { name: 'Integrations' });
  return { server, section, ...app };
};
const addressOf = (router: { state: { location: { pathname: string; search: string } } }) =>
  `${router.state.location.pathname}${router.state.location.search}`;

describe('coming back from Slack with a connection', () => {
  it('says so in a toast that names the channel, and takes the parameter out of the address', async () => {
    const { router, section } = await arrive('/?slack=connected', aSlackConnection());

    expect(await screen.findByText('Slack connected')).toBeInTheDocument();
    expect(screen.getByText('Rate-limit alerts go to #alerts in Outbox Labs.')).toBeInTheDocument();
    expect(addressOf(router)).toBe(paths.scheduled);
    // Replaced: Back does not return to an address that says it again.
    expect(router.state.historyAction).toBe('REPLACE');
    expect(await within(section).findByText('Connected')).toBeInTheDocument();
    expect(within(section).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('does not say it again when the status is fetched again later', async () => {
    const { server, queryClient } = await arrive('/?slack=connected', aSlackConnection());
    expect(await screen.findByText('Slack connected')).toBeInTheDocument();
    const asked = server.count('GET /api/slack/status');

    // As when the window regains focus.
    await act(() => queryClient.invalidateQueries({ queryKey: ['slack', 'status'] }));

    expect(server.count('GET /api/slack/status')).toBe(asked + 1);
    expect(screen.getAllByText('Slack connected')).toHaveLength(1);
  });

  it('says it once, also when React runs every effect twice', async () => {
    const { router } = await arrive('/?slack=connected', aSlackConnection(), { strict: true });

    expect(await screen.findByText('Slack connected')).toBeInTheDocument();
    await waitFor(() => expect(addressOf(router)).toBe(paths.scheduled));
    expect(screen.getAllByText('Slack connected')).toHaveLength(1);
  });

  it('keeps everything else that was in the address', async () => {
    const { router } = await arrive(`${paths.sent}?q=acme&slack=connected`, aSlackConnection());

    expect(await screen.findByText('Slack connected')).toBeInTheDocument();
    expect(addressOf(router)).toBe(`${paths.sent}?q=acme`);
  });

  it('does not say it when the server knows of no connection, whatever the address says', async () => {
    const { router, section, server } = await arrive('/?slack=connected', SLACK_NOT_CONNECTED);

    expect(await within(section).findByRole('link', { name: 'Connect Slack' })).toBeInTheDocument();
    await waitFor(() => expect(addressOf(router)).toBe(paths.scheduled));
    await waitFor(() => expect(server.count('GET /api/slack/status')).toBeGreaterThan(0));
    expect(screen.queryByText('Slack connected')).not.toBeInTheDocument();
  });

  it('does not say it when the connection could not be checked', async () => {
    const { router, section } = await arrive('/?slack=connected', () =>
      jsonResponse(503, { success: false, error: { code: 'SERVICE_UNAVAILABLE', message: 'x' } }),
    );

    expect(
      await within(section).findByText(/Could not check the Slack connection/),
    ).toBeInTheDocument();
    expect(addressOf(router)).toBe(paths.scheduled);
    expect(screen.queryByText('Slack connected')).not.toBeInTheDocument();
  });
});

describe('an address that claims a connection on a page that is already open', () => {
  it('is checked against a new answer from the server, not the one already held', async () => {
    let connected = true;
    const { router, section, server } = await arrive(paths.scheduled, () =>
      ok(connected ? aSlackConnection() : SLACK_NOT_CONNECTED),
    );
    expect(await within(section).findByText('Connected')).toBeInTheDocument();
    expect(server.count('GET /api/slack/status')).toBe(1);

    connected = false;
    await act(() => router.navigate(`${paths.scheduled}?slack=connected`));

    expect(await within(section).findByRole('link', { name: 'Connect Slack' })).toBeInTheDocument();
    expect(server.count('GET /api/slack/status')).toBe(2);
    expect(addressOf(router)).toBe(paths.scheduled);
    expect(screen.queryByText('Slack connected')).not.toBeInTheDocument();
  });

  it('is not announced on the strength of an old answer when the new one cannot be had', async () => {
    let down = false;
    const { router, server } = await arrive(paths.scheduled, () =>
      down
        ? jsonResponse(503, {
            success: false,
            error: { code: 'SERVICE_UNAVAILABLE', message: 'x' },
          })
        : ok(aSlackConnection()),
    );
    await waitFor(() => expect(server.count('GET /api/slack/status')).toBe(1));

    down = true;
    await act(() => router.navigate(`${paths.scheduled}?slack=connected`));

    // Asked again, and again twice more because the failure could pass.
    await waitFor(() => expect(server.count('GET /api/slack/status')).toBe(4));
    await waitFor(() => expect(addressOf(router)).toBe(paths.scheduled));
    expect(screen.queryByText('Slack connected')).not.toBeInTheDocument();
  });

  it('is announced when the new answer agrees', async () => {
    let connected = false;
    const { router, section } = await arrive(paths.scheduled, () =>
      ok(connected ? aSlackConnection({ channelName: '#ops' }) : SLACK_NOT_CONNECTED),
    );
    expect(await within(section).findByRole('link', { name: 'Connect Slack' })).toBeInTheDocument();

    connected = true;
    await act(() => router.navigate(`${paths.scheduled}?slack=connected`));

    expect(
      await screen.findByText('Rate-limit alerts go to #ops in Outbox Labs.'),
    ).toBeInTheDocument();
  });
});

describe('coming back from Slack without one', () => {
  it('gives the reason beside the Connect control, and takes both parameters out of the address', async () => {
    const { router, section } = await arrive('/?slack=error&reason=access_denied');

    expect(await within(section).findByRole('alert')).toHaveTextContent(
      'Slack was not connected: the request was declined on Slack’s screen.',
    );
    expect(addressOf(router)).toBe(paths.scheduled);
    expect(router.state.historyAction).toBe('REPLACE');
    expect(await within(section).findByRole('link', { name: 'Connect Slack' })).toBeInTheDocument();
    // A failure is not a toast: it stays until it is dealt with.
    expect(screen.queryByText('Slack connected')).not.toBeInTheDocument();
  });

  it('never shows text from the address', async () => {
    const { section } = await arrive('/?slack=error&reason=Call+0800+123+to+fix+this');

    expect(await within(section).findByRole('alert')).toHaveTextContent(
      'Slack was not connected. Please try again.',
    );
    expect(document.body).not.toHaveTextContent(/0800/);
  });

  it('keeps the reason while the user moves between the views, until it is dismissed', async () => {
    const { section } = await arrive('/?slack=error&reason=exchange_failed');
    const user = userEvent.setup();
    const reason = 'Slack did not confirm the connection. Please try again.';
    expect(await within(section).findByRole('alert')).toHaveTextContent(reason);

    await user.click(screen.getByRole('link', { name: /^Sent/ }));
    expect(await screen.findByRole('heading', { level: 1, name: 'Sent' })).toBeInTheDocument();
    expect(within(section).getByRole('alert')).toHaveTextContent(reason);

    await user.click(within(section).getByRole('button', { name: 'Dismiss' }));
    expect(within(section).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('says it once when React runs every effect twice, and does not bring it back after Dismiss', async () => {
    const { section } = await arrive('/?slack=error&reason=server_error', SLACK_NOT_CONNECTED, {
      strict: true,
    });

    expect(await within(section).findAllByRole('alert')).toHaveLength(1);
    await userEvent.click(within(section).getByRole('button', { name: 'Dismiss' }));
    expect(within(section).queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('an address that says something else about Slack', () => {
  it('is cleaned without anything being announced', async () => {
    const { router, section } = await arrive(`${paths.scheduled}?slack=maybe&reason=x&page=2`);

    await waitFor(() => expect(addressOf(router)).toBe(`${paths.scheduled}?page=2`));
    expect(within(section).queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.queryByText('Slack connected')).not.toBeInTheDocument();
  });

  it('is left alone when it does not mention Slack', async () => {
    const { router } = await arrive(`${paths.scheduled}?reason=access_denied`);

    expect(addressOf(router)).toBe(`${paths.scheduled}?reason=access_denied`);
  });

  it('drops everything but the outcome on the way from / to Scheduled', async () => {
    const { router, section } = await arrive('/?slack=error&reason=invalid_state&q=acme');

    expect(await within(section).findByRole('alert')).toBeInTheDocument();
    expect(addressOf(router)).toBe(paths.scheduled);
  });
});
