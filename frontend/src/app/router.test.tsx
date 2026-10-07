import { render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { paths } from '../lib/paths';
import { RouteErrorPage } from '../pages/RouteErrorPage';
import { accessibilityViolations } from '../test/a11y';
import { fakeApiWithSession, renderApp, TEST_USER } from '../test/app';

/** Opens the application at an address, signed in unless told otherwise. */
const visit = (path: string, signedIn = true) => {
  fakeApiWithSession(signedIn ? TEST_USER : null);
  return renderApp(path).router;
};
const heading = (name: string) => screen.findByRole('heading', { level: 1, name });

describe('the routes', () => {
  it('/login shows its page to a visitor who is not signed in', async () => {
    visit(paths.login, false);

    expect(await heading('Login')).toBeInTheDocument();
  });

  it.each([
    [paths.scheduled, 'Scheduled'],
    [paths.sent, 'Sent'],
    [paths.email('0192f3a1-0000-7000-8000-000000000001'), 'Email'],
  ])('%s shows its page', async (path, title) => {
    visit(path);

    expect(await heading(title)).toBeInTheDocument();
  });

  it('/ goes to Scheduled, and replaces the entry so that Back does not return to it', async () => {
    const router = visit('/');

    expect(await heading('Scheduled')).toBeInTheDocument();
    expect(router.state.location.pathname).toBe(paths.scheduled);
    expect(router.state.historyAction).toBe('REPLACE');
  });

  it('/compose is loaded when it is opened, and then shown', async () => {
    visit(paths.compose);

    expect(await heading('Compose New Email')).toBeInTheDocument();
  });

  it.each(['/nowhere', '/scheduled/extra', '/emails', '/login/again', '/SCHEDULED/x'])(
    '%s shows the not-found page, with a way back',
    async (path) => {
      visit(path);

      expect(await heading('Page not found')).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'Go to Scheduled' })).toHaveAttribute(
        'href',
        paths.scheduled,
      );
    },
  );

  it('puts the mail views inside the shell, and the full-page views outside it', async () => {
    visit(paths.scheduled);
    await heading('Scheduled');
    expect(screen.getByRole('complementary', { name: 'Sidebar' })).toBeInTheDocument();
  });

  it.each([
    [paths.login, false],
    [paths.compose, true],
    [paths.email('abc'), true],
  ])('%s has no sidebar', async (path, signedIn) => {
    visit(path, signedIn);
    await screen.findByRole('heading', { level: 1 });

    expect(screen.queryByRole('complementary', { name: 'Sidebar' })).not.toBeInTheDocument();
  });

  it('shows an error page, not a blank screen, when a route throws', async () => {
    const Broken = (): never => {
      throw new Error('a secret detail of the failure');
    };
    const broken = createMemoryRouter(
      [{ errorElement: <RouteErrorPage />, children: [{ path: '/broken', Component: Broken }] }],
      { initialEntries: ['/broken'] },
    );
    // React logs the error it caught; that is expected here.
    vi.spyOn(console, 'error').mockImplementation(() => {});

    render(<RouterProvider router={broken} />);

    expect(await heading('Something went wrong')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reload' })).toBeInTheDocument();
    // What went wrong is for the developer, not for the page.
    expect(document.body).not.toHaveTextContent('secret detail');
    expect(await accessibilityViolations()).toEqual([]);
  });

  it('says "not found" when a loader answers 404, and something else for any other failure', async () => {
    const missing = createMemoryRouter(
      [
        {
          errorElement: <RouteErrorPage />,
          children: [
            {
              path: '/gone',
              loader: () => {
                // eslint-disable-next-line @typescript-eslint/only-throw-error
                throw new Response(null, { status: 404 });
              },
              element: null,
            },
          ],
        },
      ],
      { initialEntries: ['/gone'] },
    );

    render(<RouterProvider router={missing} />);

    expect(await heading('Page not found')).toBeInTheDocument();
    expect(screen.getByRole('alert')).toHaveTextContent('There is nothing at this address.');
  });

  it('reloads the page from the error page’s one button', async () => {
    const Broken = (): never => {
      throw new Error('x');
    };
    const broken = createMemoryRouter(
      [{ errorElement: <RouteErrorPage />, children: [{ path: '/broken', Component: Broken }] }],
      { initialEntries: ['/broken'] },
    );
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const reload = vi.fn();
    vi.stubGlobal('location', { ...window.location, reload });
    render(<RouterProvider router={broken} />);

    (await screen.findByRole('button', { name: 'Reload' })).click();

    expect(reload).toHaveBeenCalledTimes(1);
  });
});

describe('paths', () => {
  it('escapes an email ID so that it cannot change the route', () => {
    expect(paths.email('a/b?c#d')).toBe('/emails/a%2Fb%3Fc%23d');
  });
});
