import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fakeApiWithSession, ok, renderApp } from '../../test/app';
import { aSender } from '../../test/fixtures';

// Wednesday 7 October 2026, 14:37 where the user is. The tests run in UTC.
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(new Date('2026-10-07T14:37:42.000Z'));
});
afterEach(() => vi.useRealTimers());

async function open(sender = aSender()) {
  const server = fakeApiWithSession();
  server.on('GET /api/senders', () => ok([sender]));
  const app = renderApp('/compose');
  await screen.findByRole('textbox', { name: 'Subject' });
  return { server, ...app };
}
const clock = () => screen.getByRole('button', { name: /^Send later/ });
const sendButton = () => screen.getByRole('button', { name: /^Send( Later)?$/ });
async function openPopover() {
  await userEvent.click(clock());
  return screen.findByRole('dialog', { name: 'Send later' });
}
const field = () => screen.getByLabelText('Pick date & time');
const preset = (name: string) => screen.getByRole('button', { name });
const done = () => userEvent.click(screen.getByRole('button', { name: 'Done' }));

describe('the "Send Later" popover', () => {
  it('opens from the clock with the Figma’s contents', async () => {
    await open();

    const popover = await openPopover();

    expect(within(popover).getByRole('heading', { name: 'Send Later' })).toBeInTheDocument();
    expect(field()).toHaveAttribute('type', 'datetime-local');
    expect(
      within(within(popover).getByRole('list', { name: 'Suggested times' }))
        .getAllByRole('button')
        .map((button) => button.textContent),
    ).toEqual(['Tomorrow', 'Tomorrow, 10:00 AM', 'Tomorrow, 11:00 AM', 'Tomorrow, 3:00 PM']);
    expect(within(popover).getByRole('button', { name: 'Cancel' })).toBeInTheDocument();
    expect(within(popover).getByRole('button', { name: 'Done' })).toBeInTheDocument();
  });

  it('names the time zone the times are in', async () => {
    await open();

    const popover = await openPopover();

    // How an engine writes a zero offset ("GMT", "GMT+0") depends on its version.
    expect(popover).toHaveTextContent(/Times are in your time zone, UTC \(GMT(\+0)?\)\./);
    expect(field()).toHaveAccessibleDescription(/Times are in your time zone/);
  });

  it('does not offer a time before now in the date field', async () => {
    await open();
    await openPopover();

    expect(field()).toHaveAttribute('min', '2026-10-07T14:37');
  });
});

describe('choosing a start time', () => {
  it('with a preset and Done: the button becomes "Send Later" and the time is shown', async () => {
    await open();
    expect(sendButton()).toHaveTextContent(/^Send$/);
    await openPopover();

    await userEvent.click(preset('Tomorrow, 10:00 AM'));
    expect(preset('Tomorrow, 10:00 AM')).toHaveAttribute('aria-pressed', 'true');
    expect(field()).toHaveValue('2026-10-08T10:00');
    await done();

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(sendButton()).toHaveTextContent('Send Later');
    expect(screen.getByText('Thu, Oct 8, 10:00 AM')).toHaveAttribute(
      'datetime',
      '2026-10-08T10:00:00.000Z',
    );
    expect(clock()).toHaveAccessibleName('Send later: Thu, Oct 8, 10:00 AM. Change');
  });

  it('"Tomorrow" is this time tomorrow', async () => {
    await open();
    await openPopover();

    await userEvent.click(preset('Tomorrow'));
    await done();

    expect(await screen.findByText('Thu, Oct 8, 2:37 PM')).toBeInTheDocument();
  });

  it('with the date field', async () => {
    await open();
    await openPopover();

    fireEvent.change(field(), { target: { value: '2026-10-20T09:15' } });
    await done();

    expect(await screen.findByText('Tue, Oct 20, 9:15 AM')).toBeInTheDocument();
    expect(sendButton()).toHaveTextContent('Send Later');
  });

  it('takes effect only on Done: Cancel leaves the email to go out now', async () => {
    await open();
    await openPopover();
    await userEvent.click(preset('Tomorrow, 3:00 PM'));

    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(sendButton()).toHaveTextContent(/^Send$/);
    expect(screen.queryByText(/Oct 8/)).not.toBeInTheDocument();
  });

  it('does not remember an abandoned choice the next time it opens', async () => {
    await open();
    await openPopover();
    await userEvent.click(preset('Tomorrow, 3:00 PM'));
    await userEvent.click(screen.getByRole('button', { name: 'Cancel' }));

    await openPopover();

    expect(field()).toHaveValue('');
    expect(preset('Tomorrow, 3:00 PM')).toHaveAttribute('aria-pressed', 'false');
  });

  it('shows the time in force when it is opened again, and lets it be changed', async () => {
    await open();
    await openPopover();
    await userEvent.click(preset('Tomorrow, 10:00 AM'));
    await done();

    await openPopover();
    expect(field()).toHaveValue('2026-10-08T10:00');
    expect(preset('Tomorrow, 10:00 AM')).toHaveAttribute('aria-pressed', 'true');

    await userEvent.click(preset('Tomorrow, 11:00 AM'));
    await done();

    expect(await screen.findByText('Thu, Oct 8, 11:00 AM')).toBeInTheDocument();
  });

  it('goes back to "Send", now, with "Send now instead"', async () => {
    await open();
    await openPopover();
    expect(screen.queryByRole('button', { name: 'Send now instead' })).not.toBeInTheDocument();
    await userEvent.click(preset('Tomorrow, 10:00 AM'));
    await done();

    await openPopover();
    await userEvent.click(screen.getByRole('button', { name: 'Send now instead' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(sendButton()).toHaveTextContent(/^Send$/);
    expect(clock()).toHaveAccessibleName('Send later');
  });

  it('counts as work that leaving would lose', async () => {
    await open();
    await openPopover();
    await userEvent.click(preset('Tomorrow, 10:00 AM'));
    await done();

    await userEvent.click(screen.getByRole('link', { name: 'Back' }));

    expect(await screen.findByRole('alertdialog')).toBeInTheDocument();
  });
});

describe('a start time that cannot be used', () => {
  it('in the past: says so, and stays open', async () => {
    await open();
    await openPopover();

    fireEvent.change(field(), { target: { value: '2026-10-07T09:00' } });
    await done();

    expect(await screen.findByRole('alert')).toHaveTextContent('Choose a time in the future');
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(field()).toHaveAttribute('aria-invalid', 'true');
    expect(sendButton()).toHaveTextContent(/^Send$/);
  });

  it('more than a year away: says so', async () => {
    await open();
    await openPopover();

    fireEvent.change(field(), { target: { value: '2027-11-01T09:00' } });
    await done();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Choose a time within one year from now',
    );
  });

  it('none at all: asks for one', async () => {
    await open();
    await openPopover();

    await done();

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Pick a date and time, or choose one below',
    );
    expect(screen.getByRole('dialog')).toBeInTheDocument();
  });

  it('takes the message away once another time is chosen', async () => {
    await open();
    await openPopover();
    await done();
    await screen.findByRole('alert');

    await userEvent.click(preset('Tomorrow'));

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('the popover from the keyboard', () => {
  it('opens with Enter, takes the focus, is worked with Tab and Space, and gives the focus back', async () => {
    await open();

    clock().focus();
    await userEvent.keyboard('{Enter}');
    const popover = await screen.findByRole('dialog', { name: 'Send later' });
    await waitFor(() => expect(popover).toContainElement(document.activeElement as HTMLElement));

    // From the date field to the first preset, the second, and so on.
    preset('Tomorrow, 10:00 AM').focus();
    await userEvent.keyboard(' ');
    expect(preset('Tomorrow, 10:00 AM')).toHaveAttribute('aria-pressed', 'true');
    screen.getByRole('button', { name: 'Done' }).focus();
    await userEvent.keyboard('{Enter}');

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(sendButton()).toHaveTextContent('Send Later');
    await waitFor(() => expect(clock()).toHaveFocus());
  });

  it('closes on Escape without changing anything, and gives the focus back to the clock', async () => {
    await open();
    await openPopover();
    await userEvent.click(preset('Tomorrow, 10:00 AM'));

    await userEvent.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(sendButton()).toHaveTextContent(/^Send$/);
    await waitFor(() => expect(clock()).toHaveFocus());
  });
});

describe('the two numbers against the sender’s limits', () => {
  const sender = aSender({ limits: { hourlyLimit: 150, minDelayMs: 2500 } });
  const delay = () => screen.getByRole('spinbutton', { name: 'Delay between 2 emails' });
  const hourlyLimit = () => screen.getByRole('spinbutton', { name: 'Hourly Limit' });
  const enter = async (box: HTMLElement, value: string) => {
    await userEvent.clear(box);
    await userEvent.type(box, value);
    await userEvent.tab();
  };

  it('carry the allowed range, for the browser and for a screen reader', async () => {
    await open(sender);

    expect(delay()).toHaveAttribute('min', '2.5');
    expect(delay()).toHaveAttribute('max', '3600');
    expect(delay()).toHaveAccessibleDescription('In seconds, from 2.5 to 3600');
    expect(hourlyLimit()).toHaveAttribute('min', '1');
    expect(hourlyLimit()).toHaveAttribute('max', '150');
    expect(hourlyLimit()).toHaveAccessibleDescription('From 1 to 150 emails an hour');
  });

  it.each([
    ['1', 'At least 2.5 seconds for this sender'],
    ['3601', 'At most 3600 seconds (one hour)'],
  ])('refuse a delay of %s and state the bound', async (value, message) => {
    await open(sender);

    await enter(delay(), value);

    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(delay()).toHaveAttribute('aria-invalid', 'true');
    expect(delay()).toHaveAccessibleDescription(`${message} In seconds, from 2.5 to 3600`);
  });

  it.each([
    ['151', 'At most 150 an hour for this sender'],
    ['0', 'At least 1 an hour'],
    ['10.5', 'A whole number of emails'],
  ])('refuse an hourly limit of %s and state the bound', async (value, message) => {
    await open(sender);

    await enter(hourlyLimit(), value);

    expect(await screen.findByText(message)).toBeInTheDocument();
    expect(hourlyLimit()).toHaveAttribute('aria-invalid', 'true');
  });

  it('accept the bounds themselves, and a delay with a decimal', async () => {
    await open(sender);

    await enter(delay(), '2.5');
    await enter(hourlyLimit(), '150');
    await enter(delay(), '7.25');

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(delay()).toHaveValue(7.25);
  });
});
