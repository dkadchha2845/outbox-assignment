import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { paths } from '../../lib/paths';
import {
  fakeApiWithSession,
  jsonResponse,
  noContent,
  ok,
  renderApp,
  TEST_USER,
  unauthenticated,
} from '../../test/app';
import type { User } from '../../types/api';
import { initialsOf } from './UserCard';

const COUNTS = { scheduled: 12, sent: 785, failed: 3 };

/** The application, signed in, at an address inside the shell. */
const open = async (path: string = paths.scheduled, user: User = TEST_USER) => {
  const server = fakeApiWithSession(user);
  server.on('GET /api/emails/counts', () => ok(COUNTS));
  const app = renderApp(path);
  const sidebar = await screen.findByRole('complementary', { name: 'Sidebar' });
  return { server, sidebar, ...app };
};
// A link of the sidebar. The Sent view has links of its own with the same words.
const link = async (name: string | RegExp) =>
  within(await screen.findByRole('complementary', { name: 'Sidebar' })).findByRole('link', {
    name,
  });

describe('the sidebar', () => {
  it('shows the wordmark, the user, Compose, and the Core section', async () => {
    const { sidebar } = await open();

    expect(within(sidebar).getByRole('img', { name: 'ONB' })).toBeInTheDocument();
    expect(within(sidebar).getByText('Oliver Brown')).toBeInTheDocument();
    expect(within(sidebar).getByText('oliver.brown@domain.io')).toBeInTheDocument();
    expect(within(sidebar).getByRole('link', { name: 'Compose' })).toHaveAttribute(
      'href',
      paths.compose,
    );
    const core = within(sidebar).getByRole('navigation', { name: 'Core' });
    expect(
      within(core)
        .getAllByRole('link')
        .map((item) => item.getAttribute('href')),
    ).toEqual([paths.scheduled, paths.sent]);
  });

  it('shows the counts the API gives', async () => {
    await open();

    expect(await link(/Scheduled\s*12/)).toBeInTheDocument();
    expect(await link(/Sent\s*785/)).toBeInTheDocument();
  });

  it('writes large counts with separators', async () => {
    const server = fakeApiWithSession();
    server.on('GET /api/emails/counts', () => ok({ scheduled: 0, sent: 12480, failed: 0 }));
    renderApp(paths.scheduled);

    expect(await link(/Sent\s*12,480/)).toBeInTheDocument();
    expect(await link(/Scheduled\s*0/)).toBeInTheDocument();
  });

  it('shows no number, not a zero, while the counts are unknown or cannot be fetched', async () => {
    const server = fakeApiWithSession();
    server.on('GET /api/emails/counts', () =>
      jsonResponse(503, { success: false, error: { code: 'SERVICE_UNAVAILABLE', message: 'x' } }),
    );
    renderApp(paths.scheduled);
    const scheduled = await link(/Scheduled/);

    await waitFor(() => expect(server.count('GET /api/emails/counts')).toBe(3));

    expect(scheduled).toHaveTextContent(/^Scheduled$/);
    // The navigation still works.
    expect(scheduled).toHaveAttribute('href', paths.scheduled);
  });

  it('marks the entry for the current address as active, and only that one', async () => {
    const { router } = await open(paths.scheduled);

    expect(await link(/Scheduled/)).toHaveAttribute('aria-current', 'page');
    expect(await link(/Sent/)).not.toHaveAttribute('aria-current');
    // And looks it: the green highlight is on the same entry.
    expect(await link(/Scheduled/)).toHaveClass('bg-primary-tint', 'font-semibold');
    expect(await link(/Sent/)).not.toHaveClass('bg-primary-tint');

    await act(() => router.navigate(paths.sent));

    expect(await link(/Sent/)).toHaveAttribute('aria-current', 'page');
    expect(await link(/Scheduled/)).not.toHaveAttribute('aria-current');
    expect(await link(/Sent/)).toHaveClass('bg-primary-tint', 'font-semibold');
    expect(await link(/Scheduled/)).not.toHaveClass('bg-primary-tint');
  });

  it('follows the address when an entry is clicked', async () => {
    const { router } = await open(paths.scheduled);

    await userEvent.click(await link(/Sent/));

    expect(router.state.location.pathname).toBe(paths.sent);
    expect(await screen.findByRole('heading', { level: 1, name: 'Sent' })).toBeInTheDocument();
    expect(await link(/Sent/)).toHaveAttribute('aria-current', 'page');
  });

  it('opens Compose from its button', async () => {
    const { router } = await open();

    await userEvent.click(await link('Compose'));

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Compose New Email' }),
    ).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(paths.compose);
  });
});

describe('the top bar', () => {
  it('has the search field, filter, and refresh', async () => {
    await open();

    expect(screen.getByRole('searchbox', { name: 'Search emails' })).toHaveAttribute(
      'placeholder',
      'Search',
    );
    expect(screen.getByRole('button', { name: 'Filter' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeInTheDocument();
  });

  it('does not offer what does not work yet: search and filter are disabled until they do', async () => {
    await open();

    expect(screen.getByRole('searchbox', { name: 'Search emails' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Filter' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeEnabled();
  });

  it('refresh fetches the counts again', async () => {
    const { server } = await open();
    await link(/Sent\s*785/);
    server.on('GET /api/emails/counts', () => ok({ scheduled: 11, sent: 786, failed: 3 }));

    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));

    expect(await link(/Sent\s*786/)).toBeInTheDocument();
    expect(await link(/Scheduled\s*11/)).toBeInTheDocument();
    expect(server.count('GET /api/emails/counts')).toBe(2);
  });
});

describe('the user card', () => {
  it("shows the user's picture, without telling its host where the request came from", async () => {
    const { sidebar } = await open(paths.scheduled, {
      ...TEST_USER,
      avatarUrl: 'https://lh3.googleusercontent.com/a/picture=s96-c',
    });

    const picture = sidebar.querySelector('img[src^="https://lh3"]');

    expect(picture).toHaveAttribute('src', 'https://lh3.googleusercontent.com/a/picture=s96-c');
    expect(picture).toHaveAttribute('referrerpolicy', 'no-referrer');
    // Decorative: the name is right beside it.
    expect(picture).toHaveAttribute('alt', '');
  });

  it('shows initials when the user has no picture', async () => {
    const { sidebar } = await open(paths.scheduled, { ...TEST_USER, avatarUrl: null });

    expect(within(sidebar).getByText('OB')).toBeInTheDocument();
    expect(sidebar.querySelector('img[src^="http"]')).toBeNull();
  });

  it('falls back to initials when the picture fails to load', async () => {
    const { sidebar } = await open(paths.scheduled, {
      ...TEST_USER,
      avatarUrl: 'https://lh3.googleusercontent.com/a/gone',
    });
    const picture = sidebar.querySelector('img[src^="https://lh3"]');
    if (!picture) throw new Error('expected the picture');

    fireEvent.error(picture);

    expect(within(sidebar).getByText('OB')).toBeInTheDocument();
    expect(sidebar.querySelector('img[src^="https://lh3"]')).toBeNull();
  });

  it('cuts a long name and a long address, and gives each in full in a tooltip', async () => {
    const long: User = {
      ...TEST_USER,
      name: 'Bartholomew Maximilian Featherstonehaugh-Cholmondeley the Third',
      email: 'bartholomew.maximilian.featherstonehaugh@a-very-long-company-name.example.com',
    };
    const { sidebar } = await open(paths.scheduled, long);

    const name = within(sidebar).getByText(long.name);
    const email = within(sidebar).getByText(long.email);

    expect(name).toHaveAttribute('title', long.name);
    expect(name).toHaveClass('truncate');
    expect(email).toHaveAttribute('title', long.email);
    expect(email).toHaveClass('truncate');
  });

  it('shows a name with markup in it as the text it is', async () => {
    const { sidebar } = await open(paths.scheduled, {
      ...TEST_USER,
      name: '<img src=x onerror=alert(1)> Oliver',
    });

    expect(within(sidebar).getByText('<img src=x onerror=alert(1)> Oliver')).toBeInTheDocument();
    expect(sidebar.querySelector('img[src="x"]')).toBeNull();
  });

  it.each([
    ['Oliver Brown', 'OB'],
    ['oliver', 'O'],
    ['  Mary   Ann   Evans ', 'ME'],
    ['', '?'],
    ['李 小龙', '李小'],
  ])('initials of "%s" are "%s"', (name, expected) => {
    expect(initialsOf(name)).toBe(expected);
  });
});

describe('signing out from the account menu', () => {
  const openMenu = async () => {
    await userEvent.click(screen.getByRole('button', { name: 'Account menu' }));
    return screen.findByRole('menu');
  };

  it('opens a menu that says who is signed in and offers to sign out', async () => {
    await open();

    const menu = await openMenu();

    expect(menu).toHaveTextContent('Signed in as');
    expect(menu).toHaveTextContent(TEST_USER.email);
    expect(within(menu).getByRole('menuitem', { name: 'Sign out' })).toBeInTheDocument();
  });

  it('signs out: the API is told, the cache is emptied, and the login page is shown', async () => {
    const { server, queryClient, router } = await open(paths.sent);
    server.on('POST /api/auth/logout', noContent);
    await link(/Sent\s*785/);
    queryClient.setQueryData(['emails', 'sent', 'list'], [{ subject: 'Private to Oliver' }]);

    await openMenu();
    // After the server has ended the session, it says so to anyone who asks.
    server.on('GET /api/auth/me', unauthenticated);
    await userEvent.click(screen.getByRole('menuitem', { name: 'Sign out' }));

    expect(await screen.findByRole('heading', { level: 1, name: 'Login' })).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(paths.login);
    expect(server.count('POST /api/auth/logout')).toBe(1);
    // Nothing of the previous user is left in memory: not the lists, not the counts.
    const cached = JSON.stringify(
      queryClient
        .getQueryCache()
        .getAll()
        .map((q) => q.state.data),
    );
    expect(cached).not.toContain('Private');
    expect(cached).not.toContain('785');
    expect(screen.queryByRole('complementary', { name: 'Sidebar' })).not.toBeInTheDocument();
  });

  it('does not reveal anything when Back is pressed afterwards', async () => {
    const { server, router } = await open(paths.scheduled);
    server.on('POST /api/auth/logout', noContent);
    await act(() => router.navigate(paths.sent));
    await screen.findByRole('heading', { level: 1, name: 'Sent' });

    await openMenu();
    server.on('GET /api/auth/me', unauthenticated);
    await userEvent.click(screen.getByRole('menuitem', { name: 'Sign out' }));
    await screen.findByRole('heading', { level: 1, name: 'Login' });

    // Back, to where the previous user was.
    await act(() => router.navigate(-1));

    expect(await screen.findByRole('heading', { level: 1, name: 'Login' })).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Scheduled' })).not.toBeInTheDocument();
    expect(screen.queryByText(TEST_USER.email)).not.toBeInTheDocument();
    expect(router.state.location.pathname).toBe(paths.login);
  });

  it('can be done from the keyboard alone', async () => {
    const { server } = await open();
    server.on('POST /api/auth/logout', noContent);
    const trigger = screen.getByRole('button', { name: 'Account menu' });

    trigger.focus();
    await userEvent.keyboard('{Enter}');
    const menu = await screen.findByRole('menu');
    expect(trigger).toHaveAttribute('aria-expanded', 'true');

    // Escape closes it and gives focus back to where it came from.
    await userEvent.keyboard('{Escape}');
    await waitFor(() => expect(menu).not.toBeInTheDocument());
    expect(trigger).toHaveFocus();

    // Open again, move to the item, and choose it.
    await userEvent.keyboard('{Enter}');
    await screen.findByRole('menu');
    await userEvent.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'Sign out' })).toHaveFocus();
    server.on('GET /api/auth/me', unauthenticated);
    await userEvent.keyboard('{Enter}');

    expect(await screen.findByRole('heading', { level: 1, name: 'Login' })).toBeInTheDocument();
    expect(server.count('POST /api/auth/logout')).toBe(1);
  });

  it('says so, and stays signed in, when the server cannot be told', async () => {
    const { server, visited } = await open(paths.sent);
    server.on('POST /api/auth/logout', () => Promise.reject(new TypeError('Failed to fetch')));

    await openMenu();
    await userEvent.click(screen.getByRole('menuitem', { name: 'Sign out' }));

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not sign out. You are still signed in.',
    );
    // The page is still there, behind the open menu.
    expect(
      screen.getByRole('heading', { level: 1, name: 'Sent', hidden: true }),
    ).toBeInTheDocument();
    expect(visited).toEqual([paths.sent]);
    // The menu is still there to try again from.
    expect(screen.getByRole('menuitem', { name: 'Sign out' })).toBeInTheDocument();
  });

  it('cannot be asked twice while the first request is on its way', async () => {
    const { server } = await open();
    let finish: (response: Response) => void = () => {};
    server.on(
      'POST /api/auth/logout',
      () => new Promise<Response>((resolve) => (finish = resolve)),
    );

    await openMenu();
    await userEvent.click(screen.getByRole('menuitem', { name: 'Sign out' }));
    const item = await screen.findByRole('menuitem', { name: 'Signing out…' });
    expect(item).toHaveAttribute('aria-disabled', 'true');
    await userEvent.click(item);

    expect(server.count('POST /api/auth/logout')).toBe(1);
    server.on('GET /api/auth/me', unauthenticated);
    finish(noContent());
    expect(await screen.findByRole('heading', { level: 1, name: 'Login' })).toBeInTheDocument();
  });
});
