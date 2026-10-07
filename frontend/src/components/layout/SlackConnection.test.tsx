import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { paths } from '../../lib/paths';
import { fakeApiWithSession, jsonResponse, ok, renderApp, type FakeApi } from '../../test/app';
import { aSlackConnection } from '../../test/fixtures';
import type { SlackStatus } from '../../types/api';

const STATUS = 'GET /api/slack/status';
const TEST = 'POST /api/slack/test';

/** The application, signed in. `status` is read on every request, so a test can change the answer. */
const open = async (status: () => SlackStatus, setUp?: (server: FakeApi) => void) => {
  const server = fakeApiWithSession();
  server.on('GET /api/emails/counts', () => ok({ scheduled: 12, sent: 785, failed: 0 }));
  server.on(STATUS, () => ok(status()));
  setUp?.(server);
  const app = renderApp(paths.scheduled);
  const section = await screen.findByRole('region', { name: 'Integrations' });
  await within(section).findByText(/Outbox Labs · /);
  return { server, section, user: userEvent.setup(), ...app };
};

const refused = (status: number, code: string, message: string) =>
  jsonResponse(status, { success: false, error: { code, message, requestId: 'req-1' } });

describe('a connected channel', () => {
  it('names the workspace and the channel, in full in a tooltip', async () => {
    const { section } = await open(() => aSlackConnection());

    expect(within(section).getByText('Connected')).toBeInTheDocument();
    expect(within(section).getByText('Outbox Labs · #alerts')).toHaveAttribute(
      'title',
      'Outbox Labs · #alerts',
    );
    expect(within(section).queryByRole('link', { name: /connect/i })).not.toBeInTheDocument();
    expect(within(section).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('says when Slack last took a message, with the full time in a tooltip', async () => {
    const { section } = await open(() =>
      aSlackConnection({ lastNotifiedAt: '2026-10-07T10:12:04.000Z' }),
    );

    const time = within(section).getByText('Oct 7, 10:12 AM');
    expect(time).toHaveAttribute('datetime', '2026-10-07T10:12:04.000Z');
    expect(time).toHaveAttribute('title', 'Wed, Oct 7, 2026, 10:12:04 AM UTC');
    expect(time.parentElement).toHaveTextContent(/^Last message Oct 7, 10:12 AM$/);
  });

  it('says that nothing has been sent yet, not a made-up time', async () => {
    const { section } = await open(() => aSlackConnection({ lastNotifiedAt: null }));

    expect(within(section).getByText('No message sent yet')).toBeInTheDocument();
    expect(within(section).queryByText(/Last message/)).not.toBeInTheDocument();
  });

  it('shows Slack’s code for a message that was not delivered', async () => {
    const { section } = await open(() => aSlackConnection({ lastError: 'http_503' }));

    expect(
      within(section).getByText('The last message was not delivered (http_503).'),
    ).toBeInTheDocument();
    // The connection still works as far as anyone knows: it can be tried.
    expect(within(section).getByRole('button', { name: 'Send test message' })).toBeEnabled();
  });
});

describe('Send test message', () => {
  it('posts once, confirms where it went, and shows the time the server recorded', async () => {
    let lastNotifiedAt: string | null = null;
    const { section, server, user } = await open(
      () => aSlackConnection({ lastNotifiedAt }),
      (api) =>
        api.on(TEST, () => {
          lastNotifiedAt = '2026-10-08T09:30:00.000Z';
          return ok({ sent: true });
        }),
    );

    await user.click(within(section).getByRole('button', { name: 'Send test message' }));

    expect(await within(section).findByRole('status')).toHaveTextContent(
      'Test message sent to #alerts.',
    );
    expect(server.count(TEST)).toBe(1);
    // The status is asked for again: the time comes from the server, not from this page.
    expect(await within(section).findByText('Oct 8, 9:30 AM')).toBeInTheDocument();
    expect(server.count(STATUS)).toBe(2);
    expect(within(section).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('cannot be pressed twice while the first is on its way', async () => {
    let answer: (response: Response) => void = () => {};
    const { section, server } = await open(
      () => aSlackConnection(),
      (api) => api.on(TEST, () => new Promise<Response>((resolve) => (answer = resolve))),
    );
    const button = within(section).getByRole('button', { name: 'Send test message' });

    // Two clicks before React has drawn anything in between: the button is not yet disabled.
    act(() => {
      button.click();
      button.click();
    });

    expect(await within(section).findByRole('button', { name: 'Sending…' })).toBeDisabled();
    await waitFor(() => expect(server.count(TEST)).toBeGreaterThan(0));
    expect(server.count(TEST)).toBe(1);
    expect(within(section).queryByRole('status')).not.toBeInTheDocument();

    answer(ok({ sent: true }));
    expect(await within(section).findByRole('button', { name: 'Send test message' })).toBeEnabled();
    expect(server.count(TEST)).toBe(1);
  });

  it('shows the server’s words when Slack does not take the message, and can be tried again', async () => {
    let lastError: string | null = null;
    let working = false;
    const { section, server, user } = await open(
      () => aSlackConnection({ lastError }),
      (api) =>
        api.on(TEST, () => {
          if (working) return ok({ sent: true });
          lastError = 'http_503';
          return refused(
            502,
            'SLACK_ERROR',
            'Slack did not accept the test message. Please try again in a moment.',
          );
        }),
    );

    await user.click(within(section).getByRole('button', { name: 'Send test message' }));

    // The message, and nothing of the error object around it.
    expect(await within(section).findByRole('alert')).toHaveTextContent(
      /^Slack did not accept the test message\. Please try again in a moment\.$/,
    );
    expect(within(section).queryByRole('status')).not.toBeInTheDocument();
    expect(
      await within(section).findByText('The last message was not delivered (http_503).'),
    ).toBeInTheDocument();
    // A write is never repeated by itself.
    expect(server.count(TEST)).toBe(1);

    working = true;
    lastError = null;
    await user.click(within(section).getByRole('button', { name: 'Send test message' }));

    expect(await within(section).findByRole('status')).toHaveTextContent(/Test message sent/);
    expect(within(section).queryByRole('alert')).not.toBeInTheDocument();
  });

  it('turns to "Reconnect" when the test finds that Slack has revoked the connection', async () => {
    let status: 'active' | 'revoked' = 'active';
    const { section, user } = await open(
      () => aSlackConnection({ status, lastError: status === 'revoked' ? 'no_service' : null }),
      (api) =>
        api.on(TEST, () => {
          status = 'revoked';
          return refused(
            502,
            'SLACK_ERROR',
            'Slack no longer accepts messages for this connection. Please reconnect Slack.',
          );
        }),
    );

    await user.click(within(section).getByRole('button', { name: 'Send test message' }));

    expect(
      await within(section).findByRole('link', { name: 'Reconnect Slack' }),
    ).toBeInTheDocument();
    expect(within(section).queryByRole('button', { name: /test message/ })).not.toBeInTheDocument();
    expect(within(section).queryByText('Connected')).not.toBeInTheDocument();
  });

  it('shows a general sentence, not a response body, when the answer is not the API’s', async () => {
    const { section, user } = await open(
      () => aSlackConnection(),
      (api) =>
        api.on(TEST, () => new Response('<html>502 Bad Gateway nginx</html>', { status: 502 })),
    );

    await user.click(within(section).getByRole('button', { name: 'Send test message' }));

    const alert = await within(section).findByRole('alert');
    expect(alert).toHaveTextContent(/could not be read/);
    expect(alert).not.toHaveTextContent(/nginx/);
  });
});

describe.each([
  ['revoked', 'no_service'],
  ['error', 'stored_webhook_unreadable'],
] as const)('a connection that is %s', (status, lastError) => {
  it('says that Slack no longer takes messages, and offers to reconnect and nothing else', async () => {
    const { section, server } = await open(() => aSlackConnection({ status, lastError }));

    const reconnect = within(section).getByRole('link', { name: 'Reconnect Slack' });
    expect(reconnect).toHaveAttribute('href', '/api/slack/connect');
    expect(reconnect).toHaveTextContent(/^Reconnect$/);
    expect(
      within(section).getByText(
        'Slack no longer accepts messages for #alerts in Outbox Labs. Reconnect to get alerts again.',
      ),
    ).toBeInTheDocument();
    // It is not "Connected", and a test message would only be refused.
    expect(within(section).queryByText('Connected')).not.toBeInTheDocument();
    expect(within(section).queryByRole('button', { name: /test message/ })).not.toBeInTheDocument();
    expect(within(section).queryByText(/Last message|No message sent/)).not.toBeInTheDocument();
    await waitFor(() => expect(server.count(STATUS)).toBe(1));
    expect(server.count(TEST)).toBe(0);
  });

  it('does not offer to reconnect on a server that has lost its Slack credentials', async () => {
    const { section } = await open(() => ({
      ...aSlackConnection({ status, lastError }),
      configured: false,
    }));

    expect(within(section).queryByRole('link')).not.toBeInTheDocument();
    expect(
      within(section).getByText(
        /Slack is not set up on this server, so it cannot be reconnected\./,
      ),
    ).toBeInTheDocument();
  });
});
