import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ScheduleResult } from '../../services/schedule';
import { fakeApiWithSession, jsonResponse, ok, renderApp, type FakeApi } from '../../test/app';
import { writeMessage } from '../../test/editor';
import { anEmail, aPage, aSender } from '../../test/fixtures';
import { formatDuration } from './ScheduleSummaryDialog';
import { fieldOf } from './useComposeSubmit';

const SCHEDULE = 'POST /api/emails/schedule';
const SENDER = aSender();

const result = (overrides: Partial<ScheduleResult> = {}): ScheduleResult => ({
  campaignId: '0192f3a1-0000-7000-8000-00000000c001',
  scheduledCount: 2,
  duplicatesRemoved: 0,
  firstSendAt: '2026-10-07T14:38:00.000Z',
  lastPlannedSendAt: '2026-10-07T14:38:02.000Z',
  effective: { delayMs: 2000, hourlyLimit: 200 },
  replayed: false,
  ...overrides,
});
const created = (overrides: Partial<ScheduleResult> = {}) =>
  jsonResponse(201, { success: true, data: result(overrides) });
const refused = (status: number, code: string, message: string, details?: object[]) =>
  jsonResponse(status, {
    success: false,
    error: { code, message, requestId: 'req-51', ...(details ? { details } : {}) },
  });

interface Sent {
  body: Record<string, unknown>;
  key: string | undefined;
}

/** Compose on a backend that records what is sent to the schedule endpoint. */
async function open() {
  const server: FakeApi = fakeApiWithSession();
  const sent: Sent[] = [];
  let answer: () => Response | Promise<Response> = () => created();
  server.on('GET /api/senders', () => ok([SENDER]));
  server.on('GET /api/emails/counts', () => ok({ scheduled: 2, sent: 0, failed: 0 }));
  server.on('GET /api/emails/scheduled', () => jsonResponse(200, aPage([anEmail(), anEmail()])));
  server.on(SCHEDULE, (init) => {
    sent.push({
      body: JSON.parse(init.body as string) as Record<string, unknown>,
      key: (init.headers as Record<string, string>)['Idempotency-Key'],
    });
    return answer();
  });
  const app = renderApp('/compose');
  await screen.findByRole('textbox', { name: 'Subject' });
  return { server, sent, answerWith: (next: typeof answer) => (answer = next), ...app };
}

/** A complete email to two people. */
async function fill(recipients = 'ada@example.com grace@example.com ') {
  await userEvent.type(screen.getByRole('textbox', { name: 'To' }), recipients);
  await userEvent.type(screen.getByRole('textbox', { name: 'Subject' }), 'Meeting follow-up');
  writeMessage('Hi, just following up.');
}
const send = () => userEvent.click(screen.getByRole('button', { name: /^Send( Later)?$/ }));
const summary = () => screen.findByRole('dialog', { name: /^Schedule .* emails?\?$/ });
const facts = (dialog: HTMLElement) =>
  Object.fromEntries(
    within(dialog)
      .getAllByRole('term')
      .map((term) => [term.textContent, term.nextElementSibling?.textContent]),
  );
const confirm = () =>
  userEvent.click(screen.getByRole('button', { name: /^(Schedule|Try again)$/ }));

afterEach(() => vi.useRealTimers());

describe('pressing Send', () => {
  it('on an empty form: says what is missing beside each field, and sends nothing', async () => {
    const { sent } = await open();

    await send();

    expect(await screen.findByText('Add at least one recipient')).toBeInTheDocument();
    expect(screen.getByText('Enter a subject')).toBeInTheDocument();
    expect(screen.getByText('Write a message')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(sent).toEqual([]);
  });

  it('on a complete form: shows the summary first, and sends nothing yet', async () => {
    const { sent } = await open();
    await fill();

    await send();

    expect(facts(await summary())).toEqual({
      Emails: '2 recipients',
      From: 'maud.kessler@ethereal.email',
      Subject: 'Meeting follow-up',
      Starts: 'Now',
      Delay: '2 seconds between emailsThe last one is planned 2 seconds after the first.',
      'Hourly limit': '200 emails an hour',
    });
    expect(sent).toEqual([]);
  });

  it('writes one email in the singular, with no talk of a last one', async () => {
    await open();
    await fill('ada@example.com ');

    await send();

    const dialog = await screen.findByRole('dialog', { name: 'Schedule 1 email?' });
    expect(facts(dialog)).toMatchObject({
      Emails: '1 recipient',
      Delay: '2 seconds between emails',
    });
  });

  it('shows the chosen start time in full, with its zone', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-07T14:37:42.000Z'));
    await open();
    await fill();
    await userEvent.click(screen.getByRole('button', { name: 'Send later' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Tomorrow, 10:00 AM' }));
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));

    await send();

    expect(facts(await summary()).Starts).toBe('Thu, Oct 8, 2026, 10:00:00 AM UTC');
  });

  it('says what the hourly limit will do when there are more emails than it allows', async () => {
    await open();
    await fill('a@x.io b@x.io c@x.io d@x.io e@x.io ');
    const limit = screen.getByRole('spinbutton', { name: 'Hourly Limit' });
    await userEvent.clear(limit);
    await userEvent.type(limit, '3');

    await send();

    expect(facts(await summary())['Hourly limit']).toBe(
      '3 emails an hourThat is fewer than the 5 to send, so the rest wait for the following hours. They stay in Scheduled, with their new times.',
    );
  });

  it('refuses a start time that has passed while the email was being written', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-07T14:37:42.000Z'));
    const { sent } = await open();
    await fill();
    await userEvent.click(screen.getByRole('button', { name: 'Send later' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Tomorrow, 10:00 AM' }));
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));

    vi.setSystemTime(new Date('2026-10-09T08:00:00.000Z'));
    await send();

    expect(await screen.findByText('Choose a time in the future')).toBeInTheDocument();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(sent).toEqual([]);
  });

  it('goes back to the form, with everything kept, on Cancel', async () => {
    const { sent } = await open();
    await fill();
    await send();
    await summary();

    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(screen.getByRole('textbox', { name: 'Subject' })).toHaveValue('Meeting follow-up');
    expect(sent).toEqual([]);
  });
});

describe('confirming the summary', () => {
  it('sends exactly what the form holds, with an Idempotency-Key', async () => {
    const { sent } = await open();
    await fill();
    await send();
    await summary();

    await confirm();

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body).toEqual({
      senderId: SENDER.id,
      subject: 'Meeting follow-up',
      bodyHtml: '<p>Hi, just following up.</p>',
      recipients: ['ada@example.com', 'grace@example.com'],
      startAt: null,
      delaySeconds: 2,
      hourlyLimit: 200,
    });
    expect(sent[0]?.key).toMatch(/^[A-Za-z0-9_.:-]{8,128}$/);
  });

  it('sends the start time as the moment itself, in UTC', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-07T14:37:42.000Z'));
    const { sent } = await open();
    await fill();
    await userEvent.click(screen.getByRole('button', { name: 'Send later' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Tomorrow, 3:00 PM' }));
    await userEvent.click(screen.getByRole('button', { name: 'Done' }));
    await send();
    await summary();

    await confirm();

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body.startAt).toBe('2026-10-08T15:00:00.000Z');
  });

  it('sends the subject without the spaces around it', async () => {
    const { sent } = await open();
    await fill();
    await userEvent.type(screen.getByRole('textbox', { name: 'Subject' }), '   ');
    await send();
    await summary();

    await confirm();

    await waitFor(() => expect(sent).toHaveLength(1));
    expect(sent[0]?.body.subject).toBe('Meeting follow-up');
  });

  it('says it is scheduling, and can be neither pressed again nor closed, until the server answers', async () => {
    const { sent, answerWith } = await open();
    answerWith(() => new Promise<Response>(() => {}));
    await fill();
    await send();
    await summary();

    await confirm();

    const busy = await screen.findByRole('button', { name: 'Scheduling…' });
    expect(busy).toBeDisabled();
    expect(busy).toHaveAttribute('aria-busy', 'true');
    expect(screen.getByRole('button', { name: 'Cancel' })).toBeDisabled();
    await userEvent.keyboard('{Escape}');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    // Send, behind the summary, is out of reach too.
    expect(screen.getByRole('button', { name: 'Send', hidden: true })).toBeDisabled();
    expect(sent).toHaveLength(1);
  });

  it('sends one request for a double click', async () => {
    const { sent } = await open();
    await fill();
    await send();
    await summary();
    const button = screen.getByRole('button', { name: 'Schedule' });

    // Two clicks before React has drawn the button as disabled.
    fireEvent.click(button);
    fireEvent.click(button);

    await screen.findByText('2 emails scheduled');
    expect(sent).toHaveLength(1);
  });

  it('on success: says so in a toast, goes to Scheduled, and does not ask about leaving', async () => {
    const { router, server } = await open();
    await fill();
    await send();
    await summary();

    await confirm();

    expect(await screen.findByText('2 emails scheduled')).toBeInTheDocument();
    expect(screen.getByText('The first goes out Wed, Oct 7, 2:38 PM.')).toBeInTheDocument();
    await waitFor(() => expect(router.state.location.pathname).toBe('/scheduled'));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
    // The Scheduled list is read from the server after the campaign exists.
    expect(await screen.findByRole('table', { name: 'Scheduled emails' })).toBeInTheDocument();
    expect(server.count('GET /api/emails/scheduled')).toBeGreaterThanOrEqual(1);
  });

  it('has the Scheduled list and the sidebar’s counts read again, though they were read a moment ago', async () => {
    const server = fakeApiWithSession();
    server.on('GET /api/senders', () => ok([SENDER]));
    server.on('GET /api/emails/counts', () => ok({ scheduled: 0, sent: 0, failed: 0 }));
    server.on('GET /api/emails/scheduled', () => jsonResponse(200, aPage([])));
    server.on(SCHEDULE, () => created());
    renderApp('/scheduled');
    // The list is in the cache, and fresh, when Compose is opened from it.
    await screen.findByRole('heading', { name: 'Nothing scheduled' });
    await userEvent.click(
      within(screen.getByRole('complementary', { name: 'Sidebar' })).getByRole('link', {
        name: 'Compose',
      }),
    );
    await screen.findByRole('textbox', { name: 'Subject' });
    const before = server.count('GET /api/emails/scheduled');
    const countsBefore = server.count('GET /api/emails/counts');
    server.on('GET /api/emails/scheduled', () => jsonResponse(200, aPage([anEmail(), anEmail()])));
    await fill();
    await send();
    await summary();

    await confirm();

    expect(await screen.findByRole('table', { name: 'Scheduled emails' })).toBeInTheDocument();
    expect(server.count('GET /api/emails/scheduled')).toBeGreaterThan(before);
    expect(server.count('GET /api/emails/counts')).toBeGreaterThan(countsBefore);
  });

  it('reports what the server stored, and the repeats it left out', async () => {
    const { answerWith } = await open();
    answerWith(() => created({ scheduledCount: 1840, duplicatesRemoved: 12 }));
    await fill();
    await send();
    await summary();

    await confirm();

    expect(await screen.findByText('1,840 emails scheduled')).toBeInTheDocument();
    expect(
      screen.getByText(
        'The first goes out Wed, Oct 7, 2:38 PM. 12 repeated addresses were left out.',
      ),
    ).toBeInTheDocument();
  });

  it('says "already scheduled" when the server answers with an earlier result', async () => {
    const { answerWith, router } = await open();
    answerWith(() => jsonResponse(200, { success: true, data: result({ replayed: true }) }));
    await fill();
    await send();
    await summary();

    await confirm();

    expect(await screen.findByText('Already scheduled: 2 emails')).toBeInTheDocument();
    await waitFor(() => expect(router.state.location.pathname).toBe('/scheduled'));
  });
});

describe('a schedule request that fails', () => {
  it('says why in the summary, and sends the same request with the same key on "Try again"', async () => {
    const { sent, answerWith, router } = await open();
    answerWith(() =>
      refused(
        503,
        'QUEUE_UNAVAILABLE',
        'The emails were saved but could not be queued. Try again.',
      ),
    );
    await fill();
    await send();
    await summary();
    await confirm();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      'Not scheduled. The emails were saved but could not be queued. Try again.',
    );
    expect(alert).toHaveTextContent('Request ID: req-51');
    expect(router.state.location.pathname).toBe('/compose');

    answerWith(() => created());
    await confirm();

    expect(await screen.findByText('2 emails scheduled')).toBeInTheDocument();
    expect(sent).toHaveLength(2);
    expect(sent[1]?.key).toBe(sent[0]?.key);
    expect(sent[1]?.body).toEqual(sent[0]?.body);
  });

  it('is not sent again by itself: a write is repeated only when the user asks', async () => {
    const { sent, answerWith } = await open();
    answerWith(() => Promise.reject(new TypeError('Failed to fetch')));
    await fill();
    await send();
    await summary();

    await confirm();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Not scheduled. Could not reach the server.',
    );
    expect(sent).toHaveLength(1);
  });

  it('keeps the key when the summary is closed and Send is pressed again', async () => {
    const { sent, answerWith } = await open();
    answerWith(() => refused(503, 'SERVICE_UNAVAILABLE', 'Try again shortly.'));
    await fill();
    await send();
    await summary();
    await confirm();
    await screen.findByRole('alert');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    await send();
    const dialog = await summary();
    // A failure from the last attempt is not shown on a fresh summary.
    expect(within(dialog).queryByRole('alert')).not.toBeInTheDocument();
    await confirm();

    await waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]?.key).toBe(sent[0]?.key);
  });

  it('puts what the server says about a field on that field, and closes the summary', async () => {
    const { answerWith } = await open();
    answerWith(() =>
      refused(422, 'VALIDATION_ERROR', 'The request is not valid.', [
        { path: 'body.hourlyLimit', message: 'must be at most 100 for this sender' },
        { path: 'body.subject', message: 'must be a single line' },
      ]),
    );
    await fill();
    await send();
    await summary();

    await confirm();

    expect(await screen.findByText('must be at most 100 for this sender')).toBeInTheDocument();
    expect(screen.getByText('must be a single line')).toBeInTheDocument();
    expect(screen.getByRole('spinbutton', { name: 'Hourly Limit' })).toHaveAttribute(
      'aria-invalid',
      'true',
    );
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('puts a refusal of the recipients on the To field', async () => {
    const { answerWith } = await open();
    answerWith(() =>
      refused(422, 'INVALID_RECIPIENTS', '1 recipient is not a valid email address.', [
        { path: 'body.recipients.1', message: 'grace@example is not a valid email address' },
      ]),
    );
    await fill();
    await send();
    await summary();

    await confirm();

    expect(
      await screen.findByText('1 recipient is not a valid email address.'),
    ).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'To' })).toHaveAttribute('aria-invalid', 'true');
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('keeps a refusal it cannot place on a field in the summary', async () => {
    const { answerWith } = await open();
    answerWith(() =>
      refused(422, 'TOO_MANY_RECIPIENTS', 'A campaign can have at most 10000 recipients.'),
    );
    await fill();
    await send();
    await summary();

    await confirm();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Not scheduled. A campaign can have at most 10000 recipients.',
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('explains a reused key: an earlier version went through, and nothing more is offered', async () => {
    const { answerWith } = await open();
    answerWith(() =>
      refused(409, 'IDEMPOTENCY_KEY_REUSED', 'This key was used with a different request.'),
    );
    await fill();
    await send();
    await summary();

    await confirm();

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('An earlier version of this email was already scheduled');
    expect(within(alert).getByRole('link', { name: 'Check Scheduled' })).toHaveAttribute(
      'href',
      '/scheduled',
    );
    expect(screen.queryByRole('button', { name: /Schedule|Try again/ })).not.toBeInTheDocument();
  });

  it('shows the server’s wording when too many were scheduled in a minute', async () => {
    const { answerWith } = await open();
    answerWith(() => refused(429, 'RATE_LIMITED', 'Too many requests. Try again in 40 seconds.'));
    await fill();
    await send();
    await summary();

    await confirm();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Not scheduled. Too many requests. Try again in 40 seconds.',
    );
  });
});

describe('the Idempotency-Key', () => {
  it('is a new one for each visit to Compose', async () => {
    const first = await open();
    first.answerWith(() => refused(503, 'SERVICE_UNAVAILABLE', 'Try again shortly.'));
    await fill();
    await send();
    await summary();
    await confirm();
    await screen.findByRole('alert');
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    // Leave, discarding the email, and come back.
    await userEvent.click(screen.getByRole('link', { name: 'Back' }));
    await userEvent.click(await screen.findByRole('button', { name: 'Discard' }));
    await userEvent.click(await screen.findByRole('link', { name: 'Compose' }));
    await screen.findByRole('textbox', { name: 'Subject' });

    await fill();
    await send();
    await summary();
    await confirm();

    await waitFor(() => expect(first.sent).toHaveLength(2));
    expect(first.sent[1]?.key).not.toBe(first.sent[0]?.key);
  });
});

describe('formatDuration', () => {
  it.each([
    [0, '0 seconds'],
    [1, '1 second'],
    [45, '45 seconds'],
    [60, '1 minute'],
    [498, '8 minutes 18 seconds'],
    [3600, '1 hour'],
    [7500, '2 hours 5 minutes'],
    [3601, '1 hour 1 second'],
    [2.4, '2 seconds'],
  ])('writes %i seconds as %j', (seconds, expected) => {
    expect(formatDuration(seconds)).toBe(expected);
  });
});

describe('fieldOf', () => {
  it.each([
    ['body.subject', 'subject'],
    ['body.recipients.3', 'recipients'],
    ['body.bodyHtml', 'bodyHtml'],
    ['body.startAt', 'startAt'],
    ['hourlyLimit', 'hourlyLimit'],
  ])('takes %j to be about %j', (path, field) => {
    expect(fieldOf(path)).toBe(field);
  });

  it.each(['headers.Idempotency-Key', 'body.count', 'query.page', ''])(
    'takes %j to be about no field of the form',
    (path) => {
      expect(fieldOf(path)).toBeNull();
    },
  );
});
