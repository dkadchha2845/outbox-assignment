import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { paths } from '../../lib/paths';
import { fakeApiWithSession, jsonResponse, ok, renderApp } from '../../test/app';
import { aSlackConnection } from '../../test/fixtures';
import type { SlackStatus } from '../../types/api';

const STATUS = 'GET /api/slack/status';

/** The application, signed in, with Slack in the given state. */
const open = async (status: SlackStatus | (() => Response | Promise<Response>)) => {
  const server = fakeApiWithSession();
  server.on('GET /api/emails/counts', () => ok({ scheduled: 12, sent: 785, failed: 0 }));
  server.on(STATUS, typeof status === 'function' ? status : () => ok(status));
  const app = renderApp(paths.scheduled);
  const section = await screen.findByRole('region', { name: 'Integrations' });
  return { server, section, ...app };
};

const unavailable = () =>
  jsonResponse(503, { success: false, error: { code: 'SERVICE_UNAVAILABLE', message: 'x' } });

describe('the Integrations section', () => {
  it('is in the sidebar, after Core', async () => {
    const { section } = await open({ configured: true, connected: false });
    const sidebar = screen.getByRole('complementary', { name: 'Sidebar' });
    const core = within(sidebar).getByRole('navigation', { name: 'Core' });

    expect(sidebar).toContainElement(section);
    expect(core.compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(within(section).getByText('Slack')).toBeInTheDocument();
  });
});

describe('Slack, not connected', () => {
  it('offers to connect, with a link to the API’s connect endpoint', async () => {
    const { section, server } = await open({ configured: true, connected: false });

    const connect = await within(section).findByRole('link', { name: 'Connect Slack' });
    // A navigation: the API redirects the browser to Slack. Nothing is fetched.
    expect(connect).toHaveAttribute('href', '/api/slack/connect');
    expect(connect).toHaveTextContent(/^Connect$/);
    expect(
      within(section).getByText('Get a message when a sender reaches its hourly limit.'),
    ).toBeInTheDocument();
    expect(within(section).queryByText('Connected')).not.toBeInTheDocument();
    expect(server.count(STATUS)).toBe(1);
  });

  it('says so, and offers nothing, on a server that has no Slack credentials', async () => {
    const { section } = await open({ configured: false, connected: false });

    expect(
      await within(section).findByText(
        'Slack is not set up on this server, so it cannot be connected.',
      ),
    ).toBeInTheDocument();
    expect(within(section).queryByRole('link')).not.toBeInTheDocument();
    expect(within(section).queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('Slack, while its state is not known', () => {
  it('offers nothing until the server has answered', async () => {
    const { section } = await open(() => new Promise<Response>(() => {}));

    expect(within(section).getByRole('status')).toHaveTextContent('Checking the Slack connection…');
    expect(within(section).queryByRole('link')).not.toBeInTheDocument();
    expect(within(section).queryByText('Connected')).not.toBeInTheDocument();
    expect(within(section).queryByText(/hourly limit/)).not.toBeInTheDocument();
  });

  it('says that it could not check, offers nothing to connect, and recovers on Retry', async () => {
    let failing = true;
    const { section, server } = await open(() =>
      failing ? unavailable() : ok({ configured: true, connected: false }),
    );

    expect(
      await within(section).findByText(/Could not check the Slack connection\./),
    ).toBeInTheDocument();
    // Not "not connected": that would offer a second connection over one that may exist.
    expect(within(section).queryByRole('link')).not.toBeInTheDocument();
    // A failure that could pass is tried again before it is shown.
    expect(server.count(STATUS)).toBe(3);

    failing = false;
    await userEvent.click(within(section).getByRole('button', { name: 'Retry checking Slack' }));

    expect(await within(section).findByRole('link', { name: 'Connect Slack' })).toBeInTheDocument();
    expect(within(section).queryByText(/Could not check/)).not.toBeInTheDocument();
  });

  it('leaves the rest of the sidebar working when Slack cannot be checked', async () => {
    await open(unavailable);
    const sidebar = screen.getByRole('complementary', { name: 'Sidebar' });

    await waitFor(() =>
      expect(within(sidebar).getByRole('link', { name: /Scheduled\s*12/ })).toBeInTheDocument(),
    );
    expect(within(sidebar).getByRole('link', { name: 'Compose' })).toBeInTheDocument();
  });
});

describe('Slack, connected', () => {
  it('says so and names the workspace and channel, with nothing to connect', async () => {
    const { section } = await open(aSlackConnection());

    expect(await within(section).findByText('Connected')).toBeInTheDocument();
    expect(within(section).getByText('Outbox Labs · #alerts')).toBeInTheDocument();
    expect(within(section).queryByRole('link', { name: 'Connect Slack' })).not.toBeInTheDocument();
  });
});
