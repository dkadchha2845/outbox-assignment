import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { authQueryKey, useAuth, useSignOut } from '../hooks/useAuth';
import { paths } from '../lib/paths';
import { api } from '../services/api';
import {
  fakeApi,
  fakeApiWithSession,
  jsonResponse,
  noContent,
  ok,
  renderApp,
  TEST_USER,
  unauthenticated,
} from '../test/app';

const heading = (name: string) => screen.findByRole('heading', { level: 1, name });
const serverError = () =>
  jsonResponse(500, { success: false, error: { code: 'INTERNAL_ERROR', message: 'Oops.' } });

describe('a visitor who is not signed in', () => {
  it.each([paths.scheduled, paths.sent, paths.compose, paths.email('abc'), '/'])(
    'is sent from %s to the login page',
    async (path) => {
      fakeApiWithSession(null);

      const { router } = renderApp(path);

      expect(await heading('Login')).toBeInTheDocument();
      expect(router.state.location.pathname).toBe(paths.login);
      // Replaced, so that Back does not bounce off the protected page again.
      expect(router.state.historyAction).toBe('REPLACE');
    },
  );

  it('is never shown the protected page on the way, not even for a moment', async () => {
    fakeApiWithSession(null);

    renderApp(paths.scheduled);

    expect(screen.queryByRole('heading', { name: 'Scheduled' })).not.toBeInTheDocument();
    await heading('Login');
    expect(screen.queryByRole('heading', { name: 'Scheduled' })).not.toBeInTheDocument();
  });

  it('sees the login page at /login', async () => {
    fakeApiWithSession(null);

    const { visited } = renderApp(paths.login);

    expect(await heading('Login')).toBeInTheDocument();
    expect(visited).toEqual([paths.login]);
  });

  it('still gets the not-found page for an address that does not exist', async () => {
    fakeApiWithSession(null);

    renderApp('/nowhere');

    expect(await heading('Page not found')).toBeInTheDocument();
  });
});

describe('a signed-in user', () => {
  it('is sent from the login page to Scheduled', async () => {
    fakeApiWithSession();

    const { router } = renderApp(paths.login);

    expect(await heading('Scheduled')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(paths.scheduled);
    expect(router.state.historyAction).toBe('REPLACE');
  });

  it('sees the page they asked for, without passing through the login page', async () => {
    fakeApiWithSession();

    const { visited } = renderApp(paths.sent);

    expect(await heading('Sent')).toBeInTheDocument();
    expect(visited).toEqual([paths.sent]);
  });

  it('is asked about once, however many parts of the page want to know', async () => {
    const server = fakeApiWithSession();

    const { router } = renderApp(paths.scheduled);
    await heading('Scheduled');
    await act(() => router.navigate(paths.sent));
    await heading('Sent');

    expect(server.count('GET /api/auth/me')).toBe(1);
  });
});

describe('while it is not yet known', () => {
  it('shows neither the page nor the login page, and says it is loading', async () => {
    let answer: (response: Response) => void = () => {};
    fakeApi({ 'GET /api/auth/me': () => new Promise<Response>((resolve) => (answer = resolve)) });

    const { visited } = renderApp(paths.scheduled);

    expect(await screen.findByRole('status')).toHaveTextContent('Loading');
    expect(screen.queryByRole('heading', { level: 1 })).not.toBeInTheDocument();
    expect(visited).toEqual([paths.scheduled]);

    // Then the answer arrives, and only then is anything decided.
    answer(ok(TEST_USER));
    expect(await heading('Scheduled')).toBeInTheDocument();
    expect(visited).toEqual([paths.scheduled]);
  });

  it('does the same on the login page: no login form for someone who turns out to be signed in', async () => {
    let answer: (response: Response) => void = () => {};
    fakeApi({ 'GET /api/auth/me': () => new Promise<Response>((resolve) => (answer = resolve)) });

    renderApp(paths.login);

    expect(await screen.findByRole('status')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Login' })).not.toBeInTheDocument();
    answer(ok(TEST_USER));
    expect(await heading('Scheduled')).toBeInTheDocument();
  });
});

describe('when the server cannot be asked', () => {
  it.each([
    ['there is no connection', () => Promise.reject(new TypeError('Failed to fetch'))],
    ['the server fails', serverError],
  ])('says so when %s, and does not send the user to the login page', async (_label, respond) => {
    const server = fakeApi({ 'GET /api/auth/me': respond });

    const { visited } = renderApp(paths.scheduled);

    expect(await heading('Can’t reach the server')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toBeInTheDocument();
    expect(visited).toEqual([paths.scheduled]);
    // It was tried again before giving up: the first try and two more.
    expect(server.count('GET /api/auth/me')).toBe(3);
  });

  it('lets the user try again, and carries on when the server is back', async () => {
    const server = fakeApi({ 'GET /api/auth/me': serverError });
    renderApp(paths.sent);
    await heading('Can’t reach the server');

    server.on('GET /api/auth/me', () => ok(TEST_USER));
    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));

    expect(await heading('Sent')).toBeInTheDocument();
  });

  it('does not show the login form either, since nobody knows whether to', async () => {
    fakeApi({ 'GET /api/auth/me': serverError });

    renderApp(paths.login);

    expect(await heading('Can’t reach the server')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Login' })).not.toBeInTheDocument();
  });
});

describe('when a later check fails', () => {
  it('keeps a signed-in user where they are: one failed refresh is not a sign-out', async () => {
    const server = fakeApiWithSession();
    const { queryClient, visited } = renderApp(paths.sent);
    await heading('Sent');

    // The window regains focus while the server is having a bad moment.
    server.on('GET /api/auth/me', serverError);
    await act(async () => {
      await queryClient.refetchQueries({ queryKey: authQueryKey });
      // The failure reaches the components a moment after the request ends.
      await new Promise((resolve) => setTimeout(resolve, 20));
    });

    // The check really was made, and really failed, with its retries.
    expect(server.count('GET /api/auth/me')).toBe(4);
    expect(queryClient.getQueryState(authQueryKey)?.status).toBe('error');
    expect(screen.getByRole('heading', { level: 1, name: 'Sent' })).toBeInTheDocument();
    expect(visited).toEqual([paths.sent]);
  });

  it('does sign the user out when a later check says nobody is signed in', async () => {
    const server = fakeApiWithSession();
    renderApp(paths.sent);
    await heading('Sent');

    // Signed out in another tab; this one finds out when it next asks.
    server.on('GET /api/auth/me', unauthenticated);
    await act(async () => {
      await api.get('/api/auth/me').catch(() => undefined);
    });

    expect(await heading('Login')).toBeInTheDocument();
  });
});

describe('when the session ends while the application is open', () => {
  it('sends the user to the login page as soon as any request is answered 401', async () => {
    const server = fakeApiWithSession();
    const { router } = renderApp(paths.scheduled);
    await heading('Scheduled');

    // The session expires on the server. Some screen makes some request.
    server.on('GET /api/emails/counts', unauthenticated);
    await act(async () => {
      await api.get('/api/emails/counts').catch(() => undefined);
    });

    expect(await heading('Login')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(paths.login);
  });

  it('removes what was fetched for that user, so the next one cannot be shown it', async () => {
    const server = fakeApiWithSession();
    const { queryClient } = renderApp(paths.scheduled);
    await heading('Scheduled');
    queryClient.setQueryData(['emails', 'sent'], [{ subject: 'Private to Oliver' }]);
    queryClient.setQueryData(['senders'], [{ email: 'oliver@ethereal.email' }]);

    server.on('GET /api/emails/counts', unauthenticated);
    await act(async () => {
      await api.get('/api/emails/counts').catch(() => undefined);
    });
    await heading('Login');

    expect(queryClient.getQueryData(['emails', 'sent'])).toBeUndefined();
    expect(queryClient.getQueryData(['senders'])).toBeUndefined();
    expect(queryClient.getQueryData(authQueryKey)).toBeNull();
    expect(
      JSON.stringify(
        queryClient
          .getQueryCache()
          .getAll()
          .map((q) => q.state.data),
      ),
    ).not.toContain('Private');
  });

  it('does nothing for a failure that is not a 401', async () => {
    const server = fakeApiWithSession();
    const { visited } = renderApp(paths.scheduled);
    await heading('Scheduled');

    server.on('GET /api/emails/counts', serverError);
    await act(async () => {
      await api.get('/api/emails/counts').catch(() => undefined);
    });

    expect(screen.getByRole('heading', { level: 1, name: 'Scheduled' })).toBeInTheDocument();
    expect(visited).toEqual([paths.scheduled]);
  });
});

describe('signing out', () => {
  /** A stand-in for the control that Phase 14 puts in the user card. */
  function SignOutProbe() {
    const auth = useAuth();
    const signOut = useSignOut();
    return (
      <div>
        <p data-testid="who">{auth.status === 'authenticated' ? auth.user.email : auth.status}</p>
        <button type="button" onClick={() => signOut.mutate()}>
          Sign out
        </button>
        {signOut.isError ? <p role="alert">Could not sign out</p> : null}
      </div>
    );
  }
  const withProbe = async () => {
    const { render } = await import('@testing-library/react');
    const { AppProviders } = await import('./providers');
    const { createQueryClient } = await import('./query-client');
    const queryClient = createQueryClient({ retryDelayMs: 0 });
    render(
      <AppProviders queryClient={queryClient}>
        <SignOutProbe />
      </AppProviders>,
    );
    return queryClient;
  };

  it('ends the session on the server, then forgets the user and their data', async () => {
    const server = fakeApiWithSession();
    server.on('POST /api/auth/logout', noContent);
    const queryClient = await withProbe();
    await waitFor(() => expect(screen.getByTestId('who')).toHaveTextContent(TEST_USER.email));
    queryClient.setQueryData(['emails', 'sent'], [{ subject: 'Private to Oliver' }]);

    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));

    await waitFor(() => expect(screen.getByTestId('who')).toHaveTextContent('unauthenticated'));
    expect(server.count('POST /api/auth/logout')).toBe(1);
    expect(queryClient.getQueryData(['emails', 'sent'])).toBeUndefined();
  });

  it('keeps the user signed in, and says so, if the server could not be told', async () => {
    const server = fakeApiWithSession();
    server.on('POST /api/auth/logout', () => Promise.reject(new TypeError('Failed to fetch')));
    const queryClient = await withProbe();
    await waitFor(() => expect(screen.getByTestId('who')).toHaveTextContent(TEST_USER.email));
    queryClient.setQueryData(['emails', 'sent'], [{ subject: 'Still here' }]);

    await userEvent.click(screen.getByRole('button', { name: 'Sign out' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not sign out');
    // The session still works, so the application does not pretend otherwise.
    expect(screen.getByTestId('who')).toHaveTextContent(TEST_USER.email);
    expect(queryClient.getQueryData(['emails', 'sent'])).toEqual([{ subject: 'Still here' }]);
    // A write is not repeated behind the user's back.
    expect(server.count('POST /api/auth/logout')).toBe(1);
  });
});

describe('the guard is not the lock', () => {
  it('asks the server and believes only the server: nothing in the browser can say "signed in"', async () => {
    const server = fakeApiWithSession(null);
    window.localStorage.setItem('user', JSON.stringify(TEST_USER));
    window.sessionStorage.setItem('token', 'anything');
    const spy = vi.spyOn(Storage.prototype, 'getItem');

    renderApp(paths.scheduled);

    expect(await heading('Login')).toBeInTheDocument();
    expect(server.count('GET /api/auth/me')).toBe(1);
    // The router keeps a note of its own in session storage. Nothing reads
    // the entries that claim a session.
    const keysRead = spy.mock.calls.map(([key]) => key);
    expect(keysRead).not.toContain('user');
    expect(keysRead).not.toContain('token');
    window.localStorage.clear();
    window.sessionStorage.clear();
  });
});
