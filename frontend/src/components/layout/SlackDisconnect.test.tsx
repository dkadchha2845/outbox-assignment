import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { paths } from '../../lib/paths';
import {
  fakeApiWithSession,
  jsonResponse,
  noContent,
  ok,
  renderApp,
  SLACK_NOT_CONNECTED,
  type FakeApi,
} from '../../test/app';
import { aSlackConnection } from '../../test/fixtures';
import type { SlackStatus } from '../../types/api';

const STATUS = 'GET /api/slack/status';
const DISCONNECT = 'POST /api/slack/disconnect';

/**
 * The application, signed in, with a connection that the fake server forgets
 * when it is asked to. Radix hides the page behind an open dialog from
 * assistive technology, so the section is found before one is opened.
 */
const open = async (
  connection: SlackStatus = aSlackConnection(),
  onDisconnect?: (forget: () => void) => Response | Promise<Response>,
) => {
  let status: SlackStatus = connection;
  const forget = () => {
    status = { configured: connection.configured, connected: false };
  };
  const server: FakeApi = fakeApiWithSession();
  server.on('GET /api/emails/counts', () => ok({ scheduled: 12, sent: 785, failed: 0 }));
  server.on(STATUS, () => ok(status));
  server.on(DISCONNECT, () => {
    if (onDisconnect) return onDisconnect(forget);
    forget();
    return noContent();
  });
  const app = renderApp(paths.scheduled);
  const section = await screen.findByRole('region', { name: 'Integrations' });
  const button = await within(section).findByRole('button', { name: 'Disconnect' });
  return { server, section, button, user: userEvent.setup(), ...app };
};

const dialog = () => screen.findByRole('alertdialog', { name: 'Disconnect Slack?' });

describe('Disconnect', () => {
  it('asks first, naming the channel that will stop getting alerts, and sends nothing yet', async () => {
    const { button, user, server } = await open();

    await user.click(button);

    expect(await dialog()).toHaveTextContent(
      'Alerts will stop going to #alerts in Outbox Labs. Emails are sent as before.',
    );
    expect(server.count(DISCONNECT)).toBe(0);
  });

  it.each([
    [
      'Cancel',
      (user: ReturnType<typeof userEvent.setup>, box: HTMLElement) =>
        user.click(within(box).getByRole('button', { name: 'Cancel' })),
    ],
    ['Escape', (user: ReturnType<typeof userEvent.setup>) => user.keyboard('{Escape}')],
  ])('%s leaves the connection as it is and returns to the button', async (_name, dismiss) => {
    const { button, section, user, server } = await open();
    await user.click(button);

    await dismiss(user, await dialog());

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(server.count(DISCONNECT)).toBe(0);
    expect(within(section).getByText('Connected')).toBeInTheDocument();
    await waitFor(() => expect(button).toHaveFocus());
  });

  it('on confirmation asks the server once, and the section goes back to "Connect"', async () => {
    const { button, section, user, server } = await open();
    await user.click(button);

    await user.click(within(await dialog()).getByRole('button', { name: 'Disconnect' }));

    const connect = await within(section).findByRole('link', { name: 'Connect Slack' });
    expect(server.count(DISCONNECT)).toBe(1);
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    expect(within(section).queryByText('Connected')).not.toBeInTheDocument();
    expect(within(section).queryByText(/Outbox Labs/)).not.toBeInTheDocument();
    expect(await screen.findByText('Slack disconnected')).toBeInTheDocument();
    // The button that had the focus is gone; what replaced it has it.
    await waitFor(() => expect(connect).toHaveFocus());
    // And the server is asked what is true now.
    await waitFor(() => expect(server.count(STATUS)).toBe(2));
  });

  it.each([
    [true, 'offers to connect'],
    [false, 'offers nothing, on a server without Slack credentials'],
  ])(
    'shows the section as not connected as soon as the server confirms, before the status is fetched again (configured: %s, %s)',
    async (configured) => {
      const server = fakeApiWithSession();
      let asked = 0;
      server.on(STATUS, () => {
        asked += 1;
        // The second answer never comes.
        return asked === 1
          ? ok({ ...aSlackConnection(), configured })
          : new Promise<Response>(() => {});
      });
      server.on(DISCONNECT, () => noContent());
      renderApp(paths.scheduled);
      const section = await screen.findByRole('region', { name: 'Integrations' });
      const user = userEvent.setup();

      await user.click(await within(section).findByRole('button', { name: 'Disconnect' }));
      await user.click(within(await dialog()).getByRole('button', { name: 'Disconnect' }));

      await waitFor(() =>
        expect(within(section).queryByText(/Outbox Labs/)).not.toBeInTheDocument(),
      );
      // What the server said about itself a moment ago still holds.
      expect(within(section).queryAllByRole('link', { name: 'Connect Slack' })).toHaveLength(
        configured ? 1 : 0,
      );
    },
  );

  it('cannot be pressed twice, or dismissed, while the request is on its way', async () => {
    let answer: (response: Response) => void = () => {};
    const { button, user, server } = await open(aSlackConnection(), (forget) => {
      forget();
      return new Promise<Response>((resolve) => (answer = resolve));
    });
    await user.click(button);
    const box = await dialog();

    await user.click(within(box).getByRole('button', { name: 'Disconnect' }));

    const busy = await within(box).findByRole('button', { name: 'Disconnecting…' });
    expect(busy).toBeDisabled();
    expect(within(box).getByRole('button', { name: 'Cancel' })).toBeDisabled();
    await user.keyboard('{Escape}');
    expect(screen.getByRole('alertdialog')).toBeInTheDocument();
    expect(server.count(DISCONNECT)).toBe(1);

    answer(noContent());
    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
  });

  it('stays open and says so when the server could not do it, and can be tried again', async () => {
    let failing = true;
    const { button, section, user, server } = await open(aSlackConnection(), (forget) => {
      if (failing) {
        return jsonResponse(503, {
          success: false,
          error: {
            code: 'SERVICE_UNAVAILABLE',
            message: 'The service is temporarily unavailable.',
            requestId: 'req-42',
          },
        });
      }
      forget();
      return noContent();
    });
    await user.click(button);
    const box = await dialog();

    await user.click(within(box).getByRole('button', { name: 'Disconnect' }));

    const alert = await within(box).findByRole('alert');
    expect(alert).toHaveTextContent('Not disconnected. The service is temporarily unavailable.');
    expect(alert).toHaveTextContent('Request ID: req-42');
    // A write is not repeated by itself, and nothing claims it worked.
    expect(server.count(DISCONNECT)).toBe(1);
    expect(screen.queryByText('Slack disconnected')).not.toBeInTheDocument();
    expect(within(section).getByText('Connected', { ignore: '[aria-hidden]' })).toBeInTheDocument();

    failing = false;
    await user.click(within(box).getByRole('button', { name: 'Try again' }));

    expect(await within(section).findByRole('link', { name: 'Connect Slack' })).toBeInTheDocument();
    expect(server.count(DISCONNECT)).toBe(2);
  });

  it('forgets an earlier failure when the dialog is opened again', async () => {
    const { button, user } = await open(aSlackConnection(), () =>
      jsonResponse(503, { success: false, error: { code: 'SERVICE_UNAVAILABLE', message: 'x' } }),
    );
    await user.click(button);
    await user.click(within(await dialog()).getByRole('button', { name: 'Disconnect' }));
    await within(await dialog()).findByRole('alert');

    await user.click(within(await dialog()).getByRole('button', { name: 'Cancel' }));
    await user.click(button);

    const box = await dialog();
    expect(within(box).queryByRole('alert')).not.toBeInTheDocument();
    expect(within(box).getByRole('button', { name: 'Disconnect' })).toBeEnabled();
  });

  it('closes on the server’s confirmation, whatever the status says afterwards', async () => {
    // A server that confirms and then still reports the connection.
    const { button, user } = await open(aSlackConnection(), () => noContent());
    await user.click(button);

    await user.click(within(await dialog()).getByRole('button', { name: 'Disconnect' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(await screen.findByText('Slack disconnected')).toBeInTheDocument();
  });

  it('is offered for a connection that Slack has revoked, beside Reconnect', async () => {
    const { button, section, user, server } = await open(
      aSlackConnection({ status: 'revoked', lastError: 'no_service' }),
    );
    expect(within(section).getByRole('link', { name: 'Reconnect Slack' })).toBeInTheDocument();

    await user.click(button);
    await user.click(within(await dialog()).getByRole('button', { name: 'Disconnect' }));

    expect(await within(section).findByRole('link', { name: 'Connect Slack' })).toBeInTheDocument();
    expect(server.count(DISCONNECT)).toBe(1);
  });

  it('works on a server that has lost its Slack credentials, and then offers nothing', async () => {
    const { button, section, user } = await open({ ...aSlackConnection(), configured: false });

    await user.click(button);
    await user.click(within(await dialog()).getByRole('button', { name: 'Disconnect' }));

    expect(
      await within(section).findByText(
        /Slack is not set up on this server, so it cannot be connected/,
      ),
    ).toBeInTheDocument();
    expect(within(section).queryByRole('link')).not.toBeInTheDocument();
  });

  it('is not there when nothing is connected', async () => {
    const server = fakeApiWithSession();
    server.on(STATUS, () => ok(SLACK_NOT_CONNECTED));
    renderApp(paths.scheduled);
    const section = await screen.findByRole('region', { name: 'Integrations' });
    await within(section).findByRole('link', { name: 'Connect Slack' });

    expect(within(section).queryByRole('button', { name: 'Disconnect' })).not.toBeInTheDocument();
  });
});
