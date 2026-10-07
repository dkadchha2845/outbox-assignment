import { render } from '@testing-library/react';
import { StrictMode, type ReactNode } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { vi } from 'vitest';
import { AppProviders } from '../app/providers';
import { createQueryClient } from '../app/query-client';
import { routes } from '../app/router';
import type { User } from '../types/api';

/** A signed-in user for tests. */
export const TEST_USER: User = {
  id: '0192f3a1-0000-7000-8000-00000000000a',
  email: 'oliver.brown@domain.io',
  name: 'Oliver Brown',
  avatarUrl: null,
};

export const jsonResponse = (status: number, body: unknown): Response =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
export const ok = (data: unknown): Response => jsonResponse(200, { success: true, data });
export const unauthenticated = (): Response =>
  jsonResponse(401, {
    success: false,
    error: { code: 'UNAUTHENTICATED', message: 'You need to log in to do that.' },
  });
export const noContent = (): Response => new Response(null, { status: 204 });

/** `query` is the request's query string, parsed: `query.get('page')`. */
type Handler = (init: RequestInit, query: URLSearchParams) => Response | Promise<Response>;

export interface FakeApi {
  /** Replaces or adds the answer to one endpoint, for example `'GET /api/auth/me'`. */
  on: (endpoint: string, handler: Handler) => void;
  /** Every request made, as `'GET /api/auth/me'`. */
  requests: string[];
  count: (endpoint: string) => number;
}

/**
 * Stands in for the backend by replacing `fetch`. An endpoint nobody set up
 * answers 404 in the API's own shape, so a test finds out about a request it
 * did not expect. Vitest restores `fetch` after each test.
 */
export function fakeApi(initial: Record<string, Handler> = {}): FakeApi {
  const handlers = new Map(Object.entries(initial));
  const requests: string[] = [];

  vi.stubGlobal(
    'fetch',
    vi.fn((url: string, init: RequestInit = {}) => {
      const [path = url, search = ''] = url.split('?');
      const endpoint = `${init.method ?? 'GET'} ${path}`;
      requests.push(endpoint);
      const handler = handlers.get(endpoint);
      return Promise.resolve().then(() =>
        handler
          ? handler(init, new URLSearchParams(search))
          : jsonResponse(404, {
              success: false,
              error: { code: 'NOT_FOUND', message: `No test handler for ${endpoint}` },
            }),
      );
    }),
  );

  return {
    on: (endpoint, handler) => handlers.set(endpoint, handler),
    requests,
    count: (endpoint) => requests.filter((made) => made === endpoint).length,
  };
}

/** What `GET /api/slack/status` answers for a user who has not connected Slack. */
export const SLACK_NOT_CONNECTED = { configured: true, connected: false } as const;

/**
 * A backend on which this user is signed in, or nobody is. Slack is not
 * connected, which is how every account starts; the sidebar asks on every
 * screen that has one, and a test about something else should not have to say so.
 */
export function fakeApiWithSession(user: User | null = TEST_USER): FakeApi {
  return fakeApi({
    'GET /api/auth/me': () => (user ? ok(user) : unauthenticated()),
    'GET /api/slack/status': () => (user ? ok(SLACK_NOT_CONNECTED) : unauthenticated()),
  });
}

/**
 * The real routes, guards and providers, opened at `path`, in memory. Returns
 * the router, the query cache, and every address the application was at, in
 * order, so that a test can tell a redirect from a flash of the wrong page.
 */
export function renderApp(path: string, { strict = false } = {}) {
  const router = createMemoryRouter(routes, { initialEntries: [path] });
  // As the browser entry point mounts it in development: every effect runs twice.
  const Mode = strict ? StrictMode : ({ children }: { children: ReactNode }) => children;
  const queryClient = createQueryClient({ retryDelayMs: 0 });
  const visited: string[] = [router.state.location.pathname];
  router.subscribe((state) => {
    if (visited.at(-1) !== state.location.pathname) visited.push(state.location.pathname);
  });

  const view = render(
    <Mode>
      <AppProviders queryClient={queryClient}>
        <RouterProvider router={router} />
      </AppProviders>
    </Mode>,
  );

  return { ...view, router, queryClient, visited };
}

/**
 * Makes the window wide or narrow for the application, which asks through
 * `matchMedia` (jsdom has none, and without one the application takes the
 * design's width). Returns a way to resize it while the test runs.
 */
export function fakeViewport(wide: boolean): (wide: boolean) => void {
  let matches = wide;
  const listeners = new Set<() => void>();
  vi.stubGlobal('matchMedia', (query: string) => ({
    media: query,
    matches,
    addEventListener: (_type: string, listener: () => void) => listeners.add(listener),
    removeEventListener: (_type: string, listener: () => void) => listeners.delete(listener),
  }));
  return (next) => {
    matches = next;
    listeners.forEach((listener) => listener());
  };
}
