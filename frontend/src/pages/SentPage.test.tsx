import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeApiWithSession, jsonResponse, ok, renderApp } from '../test/app';
import { aPage, aSentEmail } from '../test/fixtures';
import type { EmailListItem } from '../types/api';

const LIST = 'GET /api/emails/sent';

const aFailedEmail = (overrides: Partial<EmailListItem> = {}) =>
  aSentEmail({
    recipient: 'bounced@example.com',
    status: 'failed',
    sentAt: null,
    failedAt: '2026-10-06T09:20:00.000Z',
    failureReason: 'The recipient address was rejected',
    ...overrides,
  });

/** A backend holding these finished emails, which filters and pages them as the real one does. */
function serverWith(all: EmailListItem[]) {
  const server = fakeApiWithSession();
  const asked: { page: string | null; status: string | null }[] = [];
  const failed = all.filter((email) => email.status === 'failed').length;
  server.on('GET /api/emails/counts', () =>
    ok({ scheduled: 0, sent: all.length - failed, failed }),
  );
  server.on(LIST, (_init, query) => {
    asked.push({ page: query.get('page'), status: query.get('status') });
    const status = query.get('status');
    const matching = status ? all.filter((email) => email.status === status) : all;
    const page = Number(query.get('page'));
    const pageSize = Number(query.get('pageSize'));
    const items = matching.slice((page - 1) * pageSize, page * pageSize);
    return jsonResponse(200, aPage(items, { page, pageSize, total: matching.length }));
  });
  return { server, asked };
}

const rows = () =>
  screen
    .getAllByRole('row')
    .slice(1)
    .map((row) =>
      within(row)
        .getAllByRole('cell')
        .map((cell) => cell.textContent),
    );
const filter = () => screen.findByRole('navigation', { name: 'Filter by status' });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-06T10:00:00.000Z'));
});
afterEach(() => vi.useRealTimers());

describe('the Sent view', () => {
  it('lists what the API returns: recipient, status, subject, and when it was sent', async () => {
    const { asked } = serverWith([aSentEmail()]);
    renderApp('/sent');

    expect(
      await screen.findByRole('table', { name: 'Sent and failed emails' }),
    ).toBeInTheDocument();
    expect(rows()).toEqual([
      [
        'To: sarah.wilson@example.com',
        'Sent',
        'Re: Project Update - Thanks for the update, Sarah. Looks good!',
        'Tue 9:15:14 AM',
      ],
    ]);
    expect(asked).toEqual([{ page: '1', status: null }]);
  });

  it('has a heading for the page', async () => {
    serverWith([aSentEmail()]);
    renderApp('/sent');

    expect(await screen.findByRole('heading', { level: 1, name: 'Sent' })).toBeInTheDocument();
  });

  it('shows a failed email as failed, with when it failed and why', async () => {
    serverWith([aFailedEmail()]);
    renderApp('/sent');
    await screen.findByRole('table');

    expect(rows()[0]?.slice(0, 2)).toEqual([
      'To: bounced@example.com',
      'Failed: The recipient address was rejected',
    ]);
    expect(rows()[0]?.[3]).toBe('Tue 9:20:00 AM');
    expect(screen.getByText('Failed', { selector: 'td span' })).toHaveAttribute(
      'title',
      'The recipient address was rejected',
    );
  });

  it('pages on the server like the Scheduled view', async () => {
    const { asked } = serverWith(
      Array.from({ length: 30 }, (_, index) => aSentEmail({ recipient: `s${index + 1}@x.io` })),
    );
    renderApp('/sent');

    await userEvent.click(await screen.findByRole('link', { name: 'Next page' }));

    expect(await screen.findByText('26–30 of 30')).toBeInTheDocument();
    expect(asked.map((request) => request.page)).toEqual(['1', '2']);
  });
});

describe('the status filter of the Sent view', () => {
  const mixed = () => [
    aSentEmail({ recipient: 'one@example.com' }),
    aFailedEmail({ recipient: 'two@example.com' }),
    aSentEmail({ recipient: 'three@example.com' }),
  ];

  it('is not shown while nothing has failed, as in the Figma', async () => {
    serverWith([aSentEmail()]);
    renderApp('/sent');
    await screen.findByRole('table');
    await screen.findByRole('link', { name: /Sent\s*1/ });

    expect(screen.queryByRole('navigation', { name: 'Filter by status' })).not.toBeInTheDocument();
  });

  it('appears once something has failed, with the server’s counts', async () => {
    serverWith(mixed());
    renderApp('/sent');

    const choices = within(await filter()).getAllByRole('link');

    expect(choices.map((choice) => choice.textContent)).toEqual(['All3', 'Sent2', 'Failed1']);
    expect(choices[0]).toHaveAttribute('aria-current', 'true');
    expect(choices[2]).not.toHaveAttribute('aria-current');
  });

  it('asks the server for the failed emails only, and says so in the address', async () => {
    const { asked } = serverWith(mixed());
    const { router } = renderApp('/sent');

    await userEvent.click(within(await filter()).getByRole('link', { name: /Failed/ }));

    expect(await screen.findByRole('table', { name: 'Failed emails' })).toBeInTheDocument();
    await waitFor(() => expect(rows().map((row) => row[0])).toEqual(['To: two@example.com']));
    expect(router.state.location.search).toBe('?status=failed');
    expect(asked.at(-1)).toEqual({ page: '1', status: 'failed' });
    expect(within(await filter()).getByRole('link', { name: /Failed/ })).toHaveAttribute(
      'aria-current',
      'true',
    );
  });

  it('asks for the sent ones only', async () => {
    const { asked } = serverWith(mixed());
    renderApp('/sent?status=sent');

    expect(await screen.findByRole('table', { name: 'Sent emails' })).toBeInTheDocument();
    expect(rows().map((row) => row[0])).toEqual(['To: one@example.com', 'To: three@example.com']);
    expect(asked).toEqual([{ page: '1', status: 'sent' }]);
  });

  it('goes back to everything, with no status left in the address', async () => {
    serverWith(mixed());
    const { router } = renderApp('/sent?status=failed');

    await userEvent.click(within(await filter()).getByRole('link', { name: /All/ }));

    await waitFor(() => expect(rows()).toHaveLength(3));
    expect(router.state.location.search).toBe('');
  });

  it('starts a filtered list at its first page', async () => {
    const many = [
      ...Array.from({ length: 30 }, () => aSentEmail()),
      aFailedEmail({ recipient: 'only@example.com' }),
    ];
    const { asked } = serverWith(many);
    const { router } = renderApp('/sent?page=2');
    await screen.findByText('26–31 of 31');

    await userEvent.click(within(await filter()).getByRole('link', { name: /Failed/ }));

    await waitFor(() => expect(rows().map((row) => row[0])).toEqual(['To: only@example.com']));
    expect(router.state.location.search).toBe('?status=failed');
    // Straight to page 1 of the failures: never page 2 of them, corrected afterwards.
    expect(asked).toEqual([
      { page: '2', status: null },
      { page: '1', status: 'failed' },
    ]);
  });

  it('ignores a status that is not one, and does not send it to the server', async () => {
    const { asked } = serverWith(mixed());
    renderApp('/sent?status=exploded');
    await screen.findByRole('table');

    expect(asked).toEqual([{ page: '1', status: null }]);
    expect(rows()).toHaveLength(3);
  });

  it('stays on screen, with a way back, when a filter matches nothing', async () => {
    serverWith([aSentEmail()]);
    renderApp('/sent?status=failed');

    expect(await screen.findByRole('heading', { name: 'No failed emails' })).toBeInTheDocument();
    expect(await filter()).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Show all' })).toHaveAttribute('href', '/sent');
  });
});
