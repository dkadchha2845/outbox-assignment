import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { Clock } from 'lucide-react';
import { MemoryRouter } from 'react-router';
import { describe, expect, it } from 'vitest';
import { fakeApiWithSession, jsonResponse, ok, renderApp } from '../../test/app';
import { aPage } from '../../test/fixtures';
import { EmptyState } from './EmptyState';

describe('EmptyState', () => {
  it('shows a title, an explanation, and the action as a link', () => {
    render(
      <MemoryRouter>
        <EmptyState icon={Clock} title="Nothing here" action={{ label: 'Add one', to: '/add' }}>
          Things you add appear here.
        </EmptyState>
      </MemoryRouter>,
    );

    expect(screen.getByRole('heading', { name: 'Nothing here' })).toBeInTheDocument();
    expect(screen.getByText('Things you add appear here.')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Add one' })).toHaveAttribute('href', '/add');
  });

  it('has no link when there is nothing to do', () => {
    render(
      <MemoryRouter>
        <EmptyState icon={Clock} title="Nothing here">
          Nothing to do either.
        </EmptyState>
      </MemoryRouter>,
    );

    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });
});

/** A backend with no emails of any kind. */
function emptyServer(counts = { scheduled: 0, sent: 0, failed: 0 }) {
  const server = fakeApiWithSession();
  server.on('GET /api/emails/counts', () => ok(counts));
  server.on('GET /api/emails/scheduled', () => jsonResponse(200, aPage([])));
  server.on('GET /api/emails/sent', () => jsonResponse(200, aPage([])));
  return server;
}
const main = () => screen.getByRole('main');

describe('the Scheduled view with nothing scheduled', () => {
  it('says so and offers Compose, in place of an empty table', async () => {
    emptyServer();
    renderApp('/scheduled');

    expect(await screen.findByRole('heading', { name: 'Nothing scheduled' })).toBeInTheDocument();
    expect(screen.getByText(/Emails you schedule wait here/)).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByRole('navigation', { name: 'Pages' })).not.toBeInTheDocument();
    expect(within(main()).getByRole('link', { name: 'Compose' })).toHaveAttribute(
      'href',
      '/compose',
    );
  });

  it('takes the user to Compose', async () => {
    emptyServer();
    const { router } = renderApp('/scheduled');
    await screen.findByRole('heading', { name: 'Nothing scheduled' });

    await userEvent.click(within(main()).getByRole('link', { name: 'Compose' }));

    // The Compose page's code is fetched when first needed, so the address changes a moment later.
    await waitFor(() => expect(router.state.location.pathname).toBe('/compose'));
  });

  it('is not shown while the list is still loading', async () => {
    const server = emptyServer();
    server.on('GET /api/emails/scheduled', () => new Promise<Response>(() => {}));
    renderApp('/scheduled');

    expect(await screen.findByText('Loading scheduled emails…')).toBeInTheDocument();
    expect(screen.queryByRole('heading', { name: 'Nothing scheduled' })).not.toBeInTheDocument();
  });
});

describe('the Sent view with nothing sent', () => {
  it('explains what will appear there, and offers nothing to click', async () => {
    emptyServer();
    renderApp('/sent');

    expect(await screen.findByRole('heading', { name: 'Nothing sent yet' })).toBeInTheDocument();
    expect(screen.getByText(/Emails move here from Scheduled as they go out/)).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(within(main()).queryByRole('link')).not.toBeInTheDocument();
  });

  it('says that nothing has failed when only the failures are asked for', async () => {
    emptyServer({ scheduled: 0, sent: 4, failed: 0 });
    renderApp('/sent?status=failed');

    expect(await screen.findByRole('heading', { name: 'No failed emails' })).toBeInTheDocument();
    expect(within(main()).getByRole('link', { name: 'Show all' })).toHaveAttribute('href', '/sent');
  });

  it('says that nothing was sent when only the sent ones are asked for', async () => {
    emptyServer({ scheduled: 0, sent: 0, failed: 2 });
    renderApp('/sent?status=sent');

    expect(await screen.findByRole('heading', { name: 'No sent emails' })).toBeInTheDocument();
  });
});
