import { act, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fakeApiWithSession, jsonResponse, ok, renderApp } from '../../test/app';
import { anEmail, aPage, aSentEmail } from '../../test/fixtures';

/** A list endpoint that answers when the test says so. */
function heldBack(server: ReturnType<typeof fakeApiWithSession>, endpoint: string) {
  const waiting: ((response: Response) => void)[] = [];
  server.on(endpoint, () => new Promise<Response>((resolve) => waiting.push(resolve)));
  return {
    answer: (response: Response) => act(() => waiting.shift()?.(response)),
    get asked() {
      return waiting.length;
    },
  };
}

/** The skeleton, found by what it says. */
const loading = async (name: string) => {
  const text = await screen.findByText(`Loading ${name}…`);
  return text.parentElement as HTMLElement;
};

describe.each([
  { path: '/scheduled', endpoint: 'GET /api/emails/scheduled', name: 'scheduled emails' },
  { path: '/sent', endpoint: 'GET /api/emails/sent', name: 'sent and failed emails' },
])('a list that is loading ($path)', ({ path, endpoint, name }) => {
  it('shows rows of grey shapes in the table it will fill, and says what is loading', async () => {
    const server = fakeApiWithSession();
    heldBack(server, endpoint);
    renderApp(path);

    const status = await loading(name);

    expect(status).toHaveTextContent(`Loading ${name}…`);
    expect(status.querySelectorAll('tbody tr')).toHaveLength(8);
    // The shapes are hidden from assistive technology: a table of nothing is not worth reading out.
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryAllByRole('row')).toEqual([]);
  });

  it('gives its rows the height and the divider of a real row, so that nothing moves', async () => {
    const server = fakeApiWithSession();
    const list = heldBack(server, endpoint);
    renderApp(path);
    const status = await loading(name);
    const skeletonRow = status.querySelector('tbody tr');
    const geometry = (row: Element | null) =>
      [...(row?.classList ?? [])].filter((name) => /^(h-|border)/.test(name)).sort();

    expect(geometry(skeletonRow)).toEqual(['border-b', 'border-line-soft', 'h-(--size-row)']);

    await list.answer(jsonResponse(200, aPage([path === '/sent' ? aSentEmail() : anEmail()])));
    const realRow = (await screen.findAllByRole('row'))[1];

    expect(geometry(realRow ?? null)).toEqual(geometry(skeletonRow));
  });

  it('replaces the shapes with the emails when they arrive', async () => {
    const server = fakeApiWithSession();
    const list = heldBack(server, endpoint);
    renderApp(path);
    await loading(name);

    await list.answer(jsonResponse(200, aPage([path === '/sent' ? aSentEmail() : anEmail()])));

    expect(await screen.findByRole('link', { name: /follow-up|Update/ })).toBeInTheDocument();
    expect(screen.queryByText(`Loading ${name}…`)).not.toBeInTheDocument();
    expect(screen.getByRole('table')).toHaveAttribute('aria-busy', 'false');
  });
});

describe('a list that is being refreshed in the background', () => {
  it('keeps its rows, shows no skeleton, and turns the refresh icon until the answer is in', async () => {
    const server = fakeApiWithSession();
    server.on('GET /api/emails/counts', () => ok({ scheduled: 1, sent: 0, failed: 0 }));
    server.on('GET /api/emails/scheduled', () => jsonResponse(200, aPage([anEmail()])));
    renderApp('/scheduled');
    const subject = await screen.findByRole('link', { name: 'Meeting follow-up' });
    const refresh = screen.getByRole('button', { name: 'Refresh' });
    await waitFor(() => expect(refresh).toHaveAttribute('aria-busy', 'false'));

    const list = heldBack(server, 'GET /api/emails/scheduled');
    await userEvent.click(refresh);
    await waitFor(() => expect(list.asked).toBe(1));

    expect(refresh).toHaveAttribute('aria-busy', 'true');
    expect(refresh.querySelector('svg')).toHaveClass('animate-spin');
    expect(subject).toBeInTheDocument();
    expect(screen.queryByText(/^Loading/)).not.toBeInTheDocument();
    // The rows are current, only possibly stale: not dimmed as when another page is coming.
    expect(screen.getByRole('table')).toHaveAttribute('aria-busy', 'false');

    await list.answer(jsonResponse(200, aPage([anEmail()])));

    await waitFor(() => expect(refresh).toHaveAttribute('aria-busy', 'false'));
    expect(refresh.querySelector('svg')).not.toHaveClass('animate-spin');
  });
});
