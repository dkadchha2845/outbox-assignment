import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { paths } from '../../lib/paths';
import { accessibilityViolations } from '../../test/a11y';
import {
  fakeApiWithSession,
  fakeViewport,
  jsonResponse,
  ok,
  renderApp,
  SLACK_NOT_CONNECTED,
} from '../../test/app';
import { anEmail, aPage, aSlackConnection } from '../../test/fixtures';
import type { SlackStatus } from '../../types/api';

/** The application on a window of the given kind, signed in, with one email in each list. */
const open = async (
  wide: boolean,
  path: string = paths.scheduled,
  slack: SlackStatus = SLACK_NOT_CONNECTED,
) => {
  const resize = fakeViewport(wide);
  const server = fakeApiWithSession();
  server.on('GET /api/emails/counts', () => ok({ scheduled: 12, sent: 785, failed: 0 }));
  server.on('GET /api/slack/status', () => ok(slack));
  server.on('GET /api/emails/scheduled', () => jsonResponse(200, aPage([anEmail()])));
  server.on('GET /api/emails/sent', () => jsonResponse(200, aPage([])));
  const app = renderApp(path);
  await screen.findByRole('searchbox');
  return { server, resize, user: userEvent.setup(), ...app };
};
const sidebars = () => screen.queryAllByRole('complementary', { name: 'Sidebar', hidden: true });
const opener = () => screen.getByRole('button', { name: 'Open navigation' });
const drawer = () => screen.findByRole('dialog', { name: 'Navigation' });

describe('on a wide window', () => {
  it('the sidebar is part of the page, and there is no button to open it', async () => {
    await open(true);

    expect(sidebars()).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Open navigation' })).not.toBeInTheDocument();
  });
});

describe('on a window narrower than 1024 px', () => {
  it('the sidebar is not on the page: the list has the width, and a button opens the sidebar', async () => {
    await open(false);

    expect(sidebars()).toHaveLength(0);
    expect(await screen.findByRole('link', { name: 'Meeting follow-up' })).toBeInTheDocument();
    // First in the top bar, before the search field.
    const searchbox = screen.getByRole('searchbox');
    expect(
      opener().compareDocumentPosition(searchbox) & Node.DOCUMENT_POSITION_FOLLOWING,
    ).toBeTruthy();
  });

  it('the button opens the whole sidebar in a panel: the user, Compose, the views, Slack', async () => {
    const { user } = await open(false, paths.scheduled, aSlackConnection());

    await user.click(opener());
    const panel = await drawer();

    expect(sidebars()).toHaveLength(1);
    expect(within(panel).getByText('Oliver Brown')).toBeInTheDocument();
    expect(within(panel).getByRole('link', { name: 'Compose' })).toBeInTheDocument();
    expect(await within(panel).findByRole('link', { name: /Sent\s*785/ })).toBeInTheDocument();
    expect(await within(panel).findByText('Outbox Labs · #alerts')).toBeInTheDocument();
    expect(await accessibilityViolations()).toEqual([]);
  });

  it('following a link in it goes there and closes it', async () => {
    const { user, router } = await open(false);
    await user.click(opener());

    await user.click(within(await drawer()).getByRole('link', { name: /^Sent/ }));

    expect(await screen.findByRole('heading', { level: 1, name: 'Sent' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(paths.sent);
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(sidebars()).toHaveLength(0);
  });

  it.each([
    ['Escape', (user: ReturnType<typeof userEvent.setup>) => user.keyboard('{Escape}')],
    [
      'its close button',
      (user: ReturnType<typeof userEvent.setup>, panel: HTMLElement) =>
        user.click(within(panel).getByRole('button', { name: 'Close navigation' })),
    ],
  ])('%s closes it and returns the focus to the button', async (_name, close) => {
    const { user } = await open(false);
    await user.click(opener());
    const panel = await drawer();
    expect(panel).toContainElement(document.activeElement as HTMLElement);

    await close(user, panel);

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(opener()).toHaveFocus();
  });

  it('says that Slack was connected without the sidebar being open', async () => {
    const { router } = await open(false, '/?slack=connected', aSlackConnection());

    expect(await screen.findByText('Slack connected')).toBeInTheDocument();
    expect(router.state.location.search).toBe('');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('opens the sidebar by itself to show why Slack was not connected', async () => {
    const { router, user } = await open(false, '/?slack=error&reason=access_denied');

    const panel = await drawer();
    expect(await within(panel).findByRole('alert')).toHaveTextContent(
      'Slack was not connected: the request was declined on Slack’s screen.',
    );
    expect(router.state.location.search).toBe('');

    // Closed, it stays closed: the reason is still there when it is opened again.
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await user.click(opener());
    expect(await within(await drawer()).findByRole('alert')).toBeInTheDocument();
  });
});

describe('when the window is resized', () => {
  it('the sidebar moves between the page and the drawer', async () => {
    const { resize } = await open(true);
    expect(sidebars()).toHaveLength(1);

    act(() => resize(false));
    expect(sidebars()).toHaveLength(0);
    expect(opener()).toBeInTheDocument();

    act(() => resize(true));
    expect(sidebars()).toHaveLength(1);
    expect(screen.queryByRole('button', { name: 'Open navigation' })).not.toBeInTheDocument();
  });
});
