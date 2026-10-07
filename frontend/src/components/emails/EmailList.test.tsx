import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ReactNode } from 'react';
import { createMemoryRouter, RouterProvider } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { paths } from '../../lib/paths';
import { anEmail, aSentEmail } from '../../test/fixtures';
import { EmailList } from './EmailList';

/** The list on a page of its own, with a stand-in for the detail page. */
function show(list: ReactNode) {
  const router = createMemoryRouter(
    [
      { path: '/', element: list },
      { path: '/emails/:id', element: <p>the detail page</p> },
    ],
    { initialEntries: ['/'] },
  );
  render(<RouterProvider router={router} />);
  return router;
}

const cellsOf = (row: HTMLElement) =>
  within(row)
    .getAllByRole('cell')
    .map((cell) => cell.textContent);

// Tuesday morning. The tests run in UTC (vite.config.ts).
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-06T08:00:00.000Z'));
});
afterEach(() => vi.useRealTimers());

describe('a scheduled row', () => {
  const email = anEmail();
  const open = () =>
    show(<EmailList view="scheduled" caption="Scheduled emails" emails={[email]} />);

  it('is a table row with the recipient, the time, the subject and preview, and the status', () => {
    open();
    const [, row] = screen.getAllByRole('row');

    expect(cellsOf(row!)).toEqual([
      'To: john.smith@example.com',
      'Tue 9:15:12 AM',
      'Meeting follow-up - Hi John, just wanted to follow up on our meeting.',
      'Scheduled',
    ]);
  });

  it('names its columns for assistive technology, in the order of the cells', () => {
    open();

    expect(screen.getByRole('table', { name: 'Scheduled emails' })).toBeInTheDocument();
    expect(screen.getAllByRole('columnheader').map((header) => header.textContent)).toEqual([
      'Recipient',
      'Scheduled for',
      'Subject',
      'Status',
    ]);
  });

  it('gives the exact moment to machines and the full date in a tooltip', () => {
    open();
    const time = screen.getByText('Tue 9:15:12 AM');

    expect(time).toHaveAttribute('datetime', '2026-10-06T09:15:12.000Z');
    expect(time).toHaveAttribute('title', 'Tue, Oct 6, 2026, 9:15:12 AM UTC');
  });

  it('links its subject to the detail page', () => {
    open();

    expect(screen.getByRole('link', { name: 'Meeting follow-up' })).toHaveAttribute(
      'href',
      paths.email(email.id),
    );
  });

  it('opens the detail page on a click anywhere in the row', async () => {
    const router = open();

    await userEvent.click(screen.getByText('To: john.smith@example.com'));

    expect(router.state.location.pathname).toBe(paths.email(email.id));
    expect(screen.getByText('the detail page')).toBeInTheDocument();
  });

  it('opens the detail page once, not twice, on a click on the subject', async () => {
    const router = open();
    const visits: string[] = [];
    router.subscribe((state) => visits.push(state.location.pathname));

    await userEvent.click(screen.getByRole('link', { name: 'Meeting follow-up' }));

    expect(visits).toEqual([paths.email(email.id)]);
  });

  it('gives a recipient too long for its column in full in a tooltip', () => {
    const recipient = `${'a'.repeat(60)}@example.com`;
    show(<EmailList view="scheduled" caption="Scheduled" emails={[anEmail({ recipient })]} />);

    expect(screen.getByText(`To: ${recipient}`)).toHaveAttribute('title', recipient);
  });

  it('shows no dangling dash for a message with no preview', () => {
    show(<EmailList view="scheduled" caption="Scheduled" emails={[anEmail({ preview: '' })]} />);
    const [, row] = screen.getAllByRole('row');

    expect(cellsOf(row!)[2]).toBe('Meeting follow-up');
  });
});

describe('a scheduled row the hourly limit has moved', () => {
  const moved = anEmail({
    scheduledAt: '2026-10-06T09:15:12.000Z',
    deferredUntil: '2026-10-06T10:00:01.000Z',
  });
  const open = () => show(<EmailList view="scheduled" caption="Scheduled" emails={[moved]} />);

  it('shows the new time, not the one first planned', () => {
    open();

    expect(screen.getByText('Tue 10:00:01 AM')).toHaveAttribute(
      'datetime',
      '2026-10-06T10:00:01.000Z',
    );
    expect(screen.queryByText('Tue 9:15:12 AM')).not.toBeInTheDocument();
  });

  it('says it was rescheduled, and from when', () => {
    open();

    expect(screen.getByText('Rescheduled')).toHaveAttribute(
      'title',
      "Moved by the sender's hourly limit. First planned for Tue, Oct 6, 2026, 9:15:12 AM UTC.",
    );
  });
});

describe('a scheduled row that is being sent right now', () => {
  it('says so', () => {
    show(
      <EmailList
        view="scheduled"
        caption="Scheduled"
        emails={[anEmail({ status: 'processing' })]}
      />,
    );

    expect(screen.getByText('Sending')).toBeInTheDocument();
  });
});

describe('a sent row', () => {
  const open = (email = aSentEmail()) =>
    show(<EmailList view="sent" caption="Sent emails" emails={[email]} />);

  it('has the Sent pill where the scheduled row has its time, and ends with when it was sent', () => {
    open();
    const [, row] = screen.getAllByRole('row');

    expect(cellsOf(row!)).toEqual([
      'To: sarah.wilson@example.com',
      'Sent',
      'Re: Project Update - Thanks for the update, Sarah. Looks good!',
      'Tue 9:15:14 AM',
    ]);
    expect(screen.getAllByRole('columnheader').map((header) => header.textContent)).toEqual([
      'Recipient',
      'Status',
      'Subject',
      'Time',
    ]);
  });

  it('marks a failed email as failed, with the reason on hover and for screen readers', () => {
    open(
      aSentEmail({
        status: 'failed',
        sentAt: null,
        failedAt: '2026-10-06T09:20:00.000Z',
        failureReason: 'The recipient address was rejected',
      }),
    );
    const [, row] = screen.getAllByRole('row');

    expect(screen.getByText('Failed')).toHaveAttribute(
      'title',
      'The recipient address was rejected',
    );
    expect(cellsOf(row!)[1]).toBe('Failed: The recipient address was rejected');
    expect(cellsOf(row!)[3]).toBe('Tue 9:20:00 AM');
    expect(screen.queryByText('Sent')).not.toBeInTheDocument();
  });

  it('shows a failed email with no recorded reason without inventing one', () => {
    open(aSentEmail({ status: 'failed', sentAt: null, failedAt: '2026-10-06T09:20:00.000Z' }));
    const [, row] = screen.getAllByRole('row');

    expect(cellsOf(row!)[1]).toBe('Failed');
  });
});

describe('the list', () => {
  it('has one row per email, in the order given', () => {
    const emails = [
      anEmail({ recipient: 'a@example.com' }),
      anEmail({ recipient: 'b@example.com' }),
      anEmail({ recipient: 'c@example.com' }),
    ];
    show(<EmailList view="scheduled" caption="Scheduled" emails={emails} />);

    // The first row is the header's.
    expect(
      screen
        .getAllByRole('row')
        .slice(1)
        .map((row) => cellsOf(row)[0]),
    ).toEqual(['To: a@example.com', 'To: b@example.com', 'To: c@example.com']);
  });

  it('is marked busy while newer rows are on their way', () => {
    show(<EmailList view="scheduled" caption="Scheduled" emails={[anEmail()]} busy />);

    expect(screen.getByRole('table')).toHaveAttribute('aria-busy', 'true');
  });
});
