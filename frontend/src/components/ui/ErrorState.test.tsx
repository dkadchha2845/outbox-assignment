import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { fakeApiWithSession, jsonResponse, ok, renderApp } from '../../test/app';
import { anEmail, aPage, aSentEmail } from '../../test/fixtures';

const serverError = () =>
  jsonResponse(503, {
    success: false,
    error: {
      code: 'SERVICE_UNAVAILABLE',
      message: 'The database is not reachable right now.',
      requestId: 'req-7f3a',
    },
  });

describe.each([
  {
    path: '/scheduled',
    endpoint: 'GET /api/emails/scheduled',
    title: 'Could not load scheduled emails',
    email: anEmail,
    subject: 'Meeting follow-up',
  },
  {
    path: '/sent',
    endpoint: 'GET /api/emails/sent',
    title: 'Could not load sent and failed emails',
    email: aSentEmail,
    subject: 'Re: Project Update',
  },
])('a list request that fails ($path)', ({ path, endpoint, title, email, subject }) => {
  it('is tried again twice, then says what the server said, with the request ID', async () => {
    const server = fakeApiWithSession();
    server.on(endpoint, serverError);
    renderApp(path);

    const alert = await screen.findByRole('alert');

    expect(alert).toHaveTextContent(title);
    expect(alert).toHaveTextContent('The database is not reachable right now.');
    expect(alert).toHaveTextContent('Request ID: req-7f3a');
    expect(server.count(endpoint)).toBe(3);
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('loads the list when Retry is pressed and the server has recovered', async () => {
    const server = fakeApiWithSession();
    server.on(endpoint, serverError);
    renderApp(path);
    const retry = await screen.findByRole('button', { name: 'Retry' });

    server.on(endpoint, () => jsonResponse(200, aPage([email()])));
    await userEvent.click(retry);

    expect(await screen.findByRole('link', { name: subject })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows the list loading again while the retry is on its way, with nothing to press twice', async () => {
    const server = fakeApiWithSession();
    server.on(endpoint, serverError);
    renderApp(path);
    const retry = await screen.findByRole('button', { name: 'Retry' });
    const before = server.count(endpoint);

    server.on(endpoint, () => new Promise<Response>(() => {}));
    await userEvent.click(retry);

    expect(await screen.findByText(/^Loading .* emails…$/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(server.count(endpoint)).toBe(before + 1);
  });

  it('says the server could not be reached when there is no connection', async () => {
    const server = fakeApiWithSession();
    server.on(endpoint, () => Promise.reject(new TypeError('Failed to fetch')));
    renderApp(path);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not reach the server. Check your connection and try again.',
    );
  });

  it('does not show the text of an answer that is not the API’s', async () => {
    const server = fakeApiWithSession();
    server.on(
      endpoint,
      () => new Response('<html>nginx 502 at upstream 10.0.0.7</html>', { status: 502 }),
    );
    renderApp(path);

    const alert = await screen.findByRole('alert');

    expect(alert).toHaveTextContent('The server gave an answer that could not be read');
    expect(alert).not.toHaveTextContent('nginx');
  });

  it('is not tried again for a request the server refuses as invalid', async () => {
    const server = fakeApiWithSession();
    server.on(endpoint, () =>
      jsonResponse(422, {
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'page must be at most 10000' },
      }),
    );
    renderApp(path);

    expect(await screen.findByRole('alert')).toHaveTextContent('page must be at most 10000');
    expect(server.count(endpoint)).toBe(1);
  });
});

describe('a list that fails to refresh', () => {
  it('keeps the rows it has, says they may be out of date, and recovers on Retry', async () => {
    const server = fakeApiWithSession();
    server.on('GET /api/emails/counts', () => ok({ scheduled: 1, sent: 0, failed: 0 }));
    server.on('GET /api/emails/scheduled', () => jsonResponse(200, aPage([anEmail()])));
    renderApp('/scheduled');
    const subject = await screen.findByRole('link', { name: 'Meeting follow-up' });

    server.on('GET /api/emails/scheduled', serverError);
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));

    const notice = await screen.findByRole('alert');
    expect(notice).toHaveTextContent('Could not refresh this list. It may be out of date.');
    expect(subject).toBeInTheDocument();
    expect(screen.getByRole('table')).toBeInTheDocument();

    server.on('GET /api/emails/scheduled', () => jsonResponse(200, aPage([anEmail()])));
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));

    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    expect(screen.getByRole('table')).toBeInTheDocument();
  });

  it('says it is trying, and cannot be asked twice, while the retry is on its way', async () => {
    const server = fakeApiWithSession();
    server.on('GET /api/emails/scheduled', () => jsonResponse(200, aPage([anEmail()])));
    renderApp('/scheduled');
    await screen.findByRole('link', { name: 'Meeting follow-up' });
    server.on('GET /api/emails/scheduled', serverError);
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));
    const retry = await screen.findByRole('button', { name: 'Retry' });
    const before = server.count('GET /api/emails/scheduled');

    server.on('GET /api/emails/scheduled', () => new Promise<Response>(() => {}));
    await userEvent.click(retry);

    const trying = await screen.findByRole('button', { name: 'Trying again…' });
    expect(trying).toBeDisabled();
    await userEvent.click(trying);
    expect(server.count('GET /api/emails/scheduled')).toBe(before + 1);
    expect(screen.getByRole('link', { name: 'Meeting follow-up' })).toBeInTheDocument();
  });
});

describe('a session that ended while a list was open', () => {
  it('goes to the login page, not to an error', async () => {
    const server = fakeApiWithSession();
    server.on('GET /api/emails/scheduled', () => jsonResponse(200, aPage([anEmail()])));
    const { router } = renderApp('/scheduled');
    await screen.findByRole('link', { name: 'Meeting follow-up' });
    const unauthenticated = () =>
      jsonResponse(401, {
        success: false,
        error: { code: 'UNAUTHENTICATED', message: 'You need to log in to do that.' },
      });
    vi.spyOn(console, 'error').mockImplementation(() => {});

    server.on('GET /api/emails/scheduled', unauthenticated);
    server.on('GET /api/auth/me', unauthenticated);
    await userEvent.click(screen.getByRole('button', { name: 'Refresh' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/login'));
    expect(screen.queryByText(/Could not/)).not.toBeInTheDocument();
  });
});
