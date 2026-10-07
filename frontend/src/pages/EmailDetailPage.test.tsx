import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LIST_REFRESH_MS } from '../hooks/useEmails';
import { fakeApiWithSession, jsonResponse, ok, renderApp, type FakeApi } from '../test/app';
import { aDetail, anEmail, aPage } from '../test/fixtures';
import type { EmailDetail } from '../types/api';

const ID = '0192f3a1-0000-7000-8000-00000000e001';
const PATH = `/emails/${ID}`;
const DETAIL = `GET /api/emails/${ID}`;

function open(
  email: Partial<EmailDetail> = {},
): { server: FakeApi } & ReturnType<typeof renderApp> {
  const server = fakeApiWithSession();
  server.on(DETAIL, () => ok(aDetail({ id: ID, ...email })));
  return { server, ...renderApp(PATH) };
}
const facts = () =>
  Object.fromEntries(
    within(screen.getByRole('region', { name: 'Delivery' }))
      .getAllByRole('term')
      .map((term) => [term.textContent, term.nextElementSibling?.textContent]),
  );
const notFound = () =>
  jsonResponse(404, { success: false, error: { code: 'NOT_FOUND', message: 'Email not found' } });

// Wednesday. The tests run in UTC (vite.config.ts).
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-07T12:00:00.000Z'));
});
afterEach(() => vi.useRealTimers());

describe('the detail of a sent email', () => {
  it('has the subject as its title, who it is from and to, and when it was sent', async () => {
    open();

    expect(
      await screen.findByRole('heading', { level: 1, name: 'Re: Project Update' }),
    ).toBeInTheDocument();
    const message = screen.getByRole('article');
    expect(within(message).getByText('Oliver Brown')).toBeInTheDocument();
    expect(within(message).getByText('<maud.kessler@ethereal.email>')).toBeInTheDocument();
    expect(within(message).getByText('to sarah.wilson@example.com')).toBeInTheDocument();
    expect(within(message).getByText('Sent', { selector: 'span' })).toBeInTheDocument();
    expect(within(message).getByText('Oct 6, 9:15 AM')).toHaveAttribute(
      'datetime',
      '2026-10-06T09:15:14.000Z',
    );
  });

  it('shows the message with its formatting', async () => {
    open();
    const message = await screen.findByRole('article');

    expect(within(message).getByText('Looks good!').tagName).toBe('STRONG');
    expect(message).toHaveTextContent('Thanks for the update, Sarah. Looks good!');
  });

  it('shows what the server recorded about the delivery', async () => {
    open();
    await screen.findByRole('article');

    expect(facts()).toEqual({
      Status: 'Sent',
      From: 'Oliver Brown <maud.kessler@ethereal.email>',
      'Scheduled for': 'Tue, Oct 6, 2026, 9:15:12 AM UTC',
      Sent: 'Tue, Oct 6, 2026, 9:15:14 AM UTC',
      Attempts: '1',
      'Message ID': '<b1946ac9-2f2a@ethereal.email>',
    });
  });

  it('links to the message on Ethereal, in a new tab that cannot reach back', async () => {
    open();
    const link = await screen.findByRole('link', { name: /View the sent message on Ethereal/ });

    expect(link).toHaveAttribute('href', 'https://ethereal.email/message/ZxY12abc');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
  });

  it('is a page of its own: no sidebar, and the user’s picture at the top', async () => {
    open();
    await screen.findByRole('article');

    expect(screen.queryByRole('complementary', { name: 'Sidebar' })).not.toBeInTheDocument();
    expect(within(screen.getByRole('banner')).getByText('OB')).toBeInTheDocument();
  });

  it('does not run a script that got into a stored message', async () => {
    open({
      bodyHtml:
        '<p>hello</p><script>window.pwned = 1</script><img src=x onerror="window.pwned = 2">',
    });
    const message = await screen.findByRole('article');

    expect(message.querySelector('script, img')).toBeNull();
    expect((window as { pwned?: number }).pwned).toBeUndefined();
  });

  it('is not asked for again on a timer: a sent email does not change', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    const { server } = open();
    await screen.findByRole('article');

    await act(() => vi.advanceTimersByTimeAsync(LIST_REFRESH_MS * 3));

    expect(server.count(DETAIL)).toBe(1);
  });
});

describe('the detail of a scheduled email', () => {
  const scheduled: Partial<EmailDetail> = {
    status: 'scheduled',
    scheduledAt: '2026-10-08T09:15:12.000Z',
    sentAt: null,
    messageId: null,
    previewUrl: null,
    attemptCount: 0,
  };

  it('shows when it will go out, and nothing about a delivery that has not happened', async () => {
    open(scheduled);
    const message = await screen.findByRole('article');

    expect(within(message).getByText('Thu 9:15:12 AM')).toHaveAttribute(
      'datetime',
      '2026-10-08T09:15:12.000Z',
    );
    expect(facts()).toEqual({
      Status: 'Scheduled',
      From: 'Oliver Brown <maud.kessler@ethereal.email>',
      'Scheduled for': 'Thu, Oct 8, 2026, 9:15:12 AM UTC',
    });
    // Not a link, and not the words of one with nowhere to go.
    expect(screen.queryByText(/Ethereal/)).not.toBeInTheDocument();
  });

  it('says where the hourly limit has moved it to, and why', async () => {
    open({ ...scheduled, deferredUntil: '2026-10-08T10:00:01.000Z' });
    const message = await screen.findByRole('article');

    expect(within(message).getByText('Thu 10:00:01 AM')).toBeInTheDocument();
    expect(facts()).toMatchObject({
      Status: 'Rescheduled',
      'Scheduled for': 'Thu, Oct 8, 2026, 9:15:12 AM UTC',
    });
    expect(facts()['Moved to']).toContain('Thu, Oct 8, 2026, 10:00:01 AM UTC');
    expect(facts()['Moved to']).toContain('hourly limit');
  });

  it('turns to Sent by itself once the worker has sent it', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    vi.setSystemTime(new Date('2026-10-07T12:00:00.000Z'));
    const { server } = open(scheduled);
    await screen.findByText('Thu 9:15:12 AM');

    server.on(DETAIL, () => ok(aDetail({ id: ID, sentAt: '2026-10-08T09:15:13.000Z' })));
    await act(() => vi.advanceTimersByTimeAsync(LIST_REFRESH_MS + 100));

    expect(await screen.findByRole('link', { name: /Ethereal/ })).toBeInTheDocument();
    expect(facts().Status).toBe('Sent');
  });

  it('says that it is being sent while the worker has it', async () => {
    open({ ...scheduled, status: 'processing' });
    const message = await screen.findByRole('article');

    expect(within(message).getAllByText('Sending')).toHaveLength(2);
  });
});

describe('the detail of a failed email', () => {
  const failed: Partial<EmailDetail> = {
    status: 'failed',
    sentAt: null,
    failedAt: '2026-10-06T09:20:00.000Z',
    failureReason: 'The recipient address was rejected',
    failureCode: 'SMTP_PERMANENT',
    messageId: null,
    previewUrl: null,
    attemptCount: 3,
  };

  it('says plainly that it was not sent, and why', async () => {
    open(failed);
    const message = await screen.findByRole('article');

    expect(within(message).getByRole('note')).toHaveTextContent(
      'This email was not sent. The recipient address was rejected',
    );
    expect(within(message).getByText('Failed', { selector: 'span' })).toBeInTheDocument();
    expect(facts()).toMatchObject({
      Status: 'Failed',
      Failed: 'Tue, Oct 6, 2026, 9:20:00 AM UTC',
      Reason: 'The recipient address was rejected',
      Attempts: '3',
    });
    expect(facts()).not.toHaveProperty('Sent');
    expect(screen.queryByRole('link', { name: /Ethereal/ })).not.toBeInTheDocument();
  });

  it('does not invent a reason that was not recorded', async () => {
    open({ ...failed, failureReason: null });

    expect(await screen.findByRole('note')).toHaveTextContent(
      'This email was not sent. The reason was not recorded.',
    );
    expect(facts()).not.toHaveProperty('Reason');
  });
});

describe('the back arrow of the detail view', () => {
  it('goes to Sent for an email that has finished', async () => {
    open();
    await screen.findByRole('article');

    expect(screen.getByRole('link', { name: 'Back' })).toHaveAttribute('href', '/sent');
  });

  it('goes to Scheduled for one that has not', async () => {
    open({ status: 'scheduled', sentAt: null });
    await screen.findByRole('article');

    expect(screen.getByRole('link', { name: 'Back' })).toHaveAttribute('href', '/scheduled');
  });

  it('goes back to the page of the list the user came from', async () => {
    const server = fakeApiWithSession();
    const row = anEmail({ id: ID });
    server.on('GET /api/emails/scheduled', (_init, query) =>
      jsonResponse(200, aPage([row], { page: Number(query.get('page')), total: 30 })),
    );
    server.on(DETAIL, () => ok(aDetail({ ...row, sentAt: null })));
    const { router } = renderApp('/scheduled?page=2');

    await userEvent.click(await screen.findByRole('link', { name: 'Meeting follow-up' }));
    await screen.findByRole('article');
    expect(screen.getByRole('link', { name: 'Back' })).toHaveAttribute('href', '/scheduled?page=2');

    await userEvent.click(screen.getByRole('link', { name: 'Back' }));

    expect(await screen.findByRole('table')).toBeInTheDocument();
    expect(router.state.location.pathname + router.state.location.search).toBe('/scheduled?page=2');
  });

  it('does the same when the row was opened by a click beside the subject', async () => {
    const server = fakeApiWithSession();
    const row = anEmail({ id: ID });
    server.on('GET /api/emails/scheduled', () =>
      jsonResponse(200, aPage([row], { page: 2, total: 30 })),
    );
    server.on(DETAIL, () => ok(aDetail({ ...row, sentAt: null })));
    renderApp('/scheduled?page=2');

    await userEvent.click(await screen.findByText(`To: ${row.recipient}`));
    await screen.findByRole('article');

    expect(screen.getByRole('link', { name: 'Back' })).toHaveAttribute('href', '/scheduled?page=2');
  });

  it.each(['//evil.example/x', 'https://evil.example', 'javascript:alert(1)', 42])(
    'does not go to %j, which is not a path of this application',
    async (from) => {
      const server = fakeApiWithSession();
      server.on(DETAIL, () => ok(aDetail({ id: ID })));
      const { router } = renderApp('/sent');
      await act(() => router.navigate(PATH, { state: { from } }));
      await screen.findByRole('article');

      expect(screen.getByRole('link', { name: 'Back' })).toHaveAttribute('href', '/sent');
    },
  );
});

describe('a detail view with no email to show', () => {
  it('shows grey shapes and says it is loading until the email arrives', async () => {
    const server = fakeApiWithSession();
    server.on(DETAIL, () => new Promise<Response>(() => {}));
    renderApp(PATH);

    expect(await screen.findByText('Loading the email…')).toBeInTheDocument();
    expect(screen.queryByRole('article')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back' })).toHaveAttribute('href', '/scheduled');
  });

  it('says the email does not exist when the server has none by that ID, without retrying', async () => {
    const server = fakeApiWithSession();
    server.on(DETAIL, notFound);
    renderApp(PATH);

    expect(
      await screen.findByRole('heading', { name: 'This email does not exist' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to Scheduled' })).toHaveAttribute(
      'href',
      '/scheduled',
    );
    expect(server.count(DETAIL)).toBe(1);
    expect(screen.queryByRole('button', { name: 'Retry' })).not.toBeInTheDocument();
  });

  it('says the same for an ID that is not an ID, and asks the server with it safely encoded', async () => {
    const server = fakeApiWithSession();
    renderApp('/emails/..%2F..%2Fauth%2Fme');

    expect(
      await screen.findByRole('heading', { name: 'This email does not exist' }),
    ).toBeInTheDocument();
    expect(server.requests).toContain('GET /api/emails/..%2F..%2Fauth%2Fme');
    expect(server.count('GET /api/auth/me')).toBe(1);
  });

  it('treats a refused ID (422) as an email that does not exist', async () => {
    const server = fakeApiWithSession();
    server.on('GET /api/emails/not-a-uuid', () =>
      jsonResponse(422, {
        success: false,
        error: { code: 'VALIDATION_ERROR', message: 'id must be a UUID' },
      }),
    );
    renderApp('/emails/not-a-uuid');

    expect(
      await screen.findByRole('heading', { name: 'This email does not exist' }),
    ).toBeInTheDocument();
  });

  it('says what went wrong and offers Retry when the server fails, and recovers', async () => {
    const server = fakeApiWithSession();
    server.on(DETAIL, () =>
      jsonResponse(503, {
        success: false,
        error: { code: 'SERVICE_UNAVAILABLE', message: 'The database is not reachable right now.' },
      }),
    );
    renderApp(PATH);

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Could not load this email');
    expect(alert).toHaveTextContent('The database is not reachable right now.');
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Email');

    server.on(DETAIL, () => ok(aDetail({ id: ID })));
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByRole('article')).toBeInTheDocument();
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
  });
});
