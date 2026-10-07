import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeApiWithSession, jsonResponse, ok, renderApp } from '../../test/app';
import { anEmail, aPage, aSentEmail } from '../../test/fixtures';

// A programming error in the Scheduled list's rows, and only there: the time
// pill throws. The Sent list does not use it.
vi.mock('../emails/TimePill', () => ({
  TimePill: () => {
    throw new Error('a bug in a row');
  },
}));

beforeEach(() => {
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

function server() {
  const api = fakeApiWithSession();
  api.on('GET /api/emails/counts', () => ok({ scheduled: 1, sent: 1, failed: 0 }));
  api.on('GET /api/emails/scheduled', () => jsonResponse(200, aPage([anEmail()])));
  api.on('GET /api/emails/sent', () => jsonResponse(200, aPage([aSentEmail()])));
  return api;
}

describe('a screen inside the shell that throws while drawing', () => {
  it('is replaced by a message, with the sidebar and the top bar still there', async () => {
    server();
    renderApp('/scheduled');

    expect(await screen.findByRole('alert')).toHaveTextContent('This screen could not be shown');
    expect(screen.getByRole('complementary', { name: 'Sidebar' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeInTheDocument();
    expect(screen.getByRole('alert')).not.toHaveTextContent('a bug in a row');
  });

  it('does not stop the user going to a screen that works', async () => {
    server();
    const { router } = renderApp('/scheduled');
    await screen.findByRole('alert');

    await userEvent.click(screen.getByRole('link', { name: /^Sent/ }));

    expect(await screen.findByRole('link', { name: 'Re: Project Update' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await waitFor(() => expect(router.state.location.pathname).toBe('/sent'));
  });
});
