import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fakeApiWithSession, jsonResponse, ok, renderApp, TEST_USER } from '../../test/app';
import { messageEditor, writeMessage } from '../../test/editor';
import { aSender } from '../../test/fixtures';
import type { Sender } from '../../types/api';

const DEFAULT = aSender({ limits: { hourlyLimit: 200, minDelayMs: 2000 } });
const SALES = aSender({
  id: '0192f3a1-0000-7000-8000-0000000000bb',
  email: 'sales.box@ethereal.email',
  displayName: 'Oliver (Sales)',
  isDefault: false,
  limits: { hourlyLimit: 50, minDelayMs: 5000 },
});
const RETIRED = aSender({
  id: '0192f3a1-0000-7000-8000-0000000000cc',
  email: 'old.box@ethereal.email',
  isDefault: false,
  isActive: false,
});

async function open(senders: Sender[] = [DEFAULT, SALES, RETIRED]) {
  const server = fakeApiWithSession();
  server.on('GET /api/senders', () => ok(senders));
  const app = renderApp('/compose');
  const from = await screen.findByRole('button', { name: /^From/ });
  return { server, from, ...app };
}
const delay = () => screen.getByRole('spinbutton', { name: 'Delay between 2 emails' });
const hourlyLimit = () => screen.getByRole('spinbutton', { name: 'Hourly Limit' });
const option = (name: RegExp) => screen.findByRole('menuitemradio', { name });

describe('the From field', () => {
  it('is named "From" and shows the address of the sender it starts with', async () => {
    const { from } = await open();

    expect(from).toHaveAccessibleName('From maud.kessler@ethereal.email');
  });

  it('lists the senders that can send, each with its name, and marks the chosen one', async () => {
    const { from } = await open();

    await userEvent.click(from);
    const options = await screen.findAllByRole('menuitemradio');

    expect(options.map((item) => item.textContent)).toEqual([
      'maud.kessler@ethereal.emailOliver Brown',
      'sales.box@ethereal.emailOliver (Sales)',
    ]);
    expect(options[0]).toHaveAttribute('aria-checked', 'true');
    expect(options[1]).toHaveAttribute('aria-checked', 'false');
    // A sender that was switched off is not offered.
    expect(screen.queryByText('old.box@ethereal.email')).not.toBeInTheDocument();
  });

  it('changes the sender, and the two numbers to that sender’s own limits', async () => {
    const { from } = await open();
    expect(delay()).toHaveValue(2);
    expect(hourlyLimit()).toHaveValue(200);

    await userEvent.click(from);
    await userEvent.click(await option(/sales\.box/));

    expect(from).toHaveAccessibleName('From sales.box@ethereal.email');
    expect(delay()).toHaveValue(5);
    expect(hourlyLimit()).toHaveValue(50);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps a number the user typed, and says so if the new sender does not allow it', async () => {
    const { from } = await open();
    await userEvent.clear(hourlyLimit());
    await userEvent.type(hourlyLimit(), '120');
    await userEvent.clear(delay());
    await userEvent.type(delay(), '10');

    await userEvent.click(from);
    await userEvent.click(await option(/sales\.box/));

    expect(hourlyLimit()).toHaveValue(120);
    expect(delay()).toHaveValue(10);
    expect(await screen.findByText('At most 50 an hour for this sender')).toBeInTheDocument();
    expect(delay()).toHaveAttribute('aria-invalid', 'false');
  });

  it('can be worked from the keyboard, and returns focus to itself', async () => {
    const { from } = await open();

    from.focus();
    await userEvent.keyboard('{Enter}');
    await screen.findByRole('menu');
    await userEvent.keyboard('{ArrowDown}{Enter}');

    await waitFor(() => expect(from).toHaveAccessibleName('From sales.box@ethereal.email'));
    await waitFor(() => expect(from).toHaveFocus());
  });
});

describe('"Add sender"', () => {
  const NEW = aSender({
    id: '0192f3a1-0000-7000-8000-0000000000dd',
    email: 'fresh.box@ethereal.email',
    isDefault: false,
    limits: { hourlyLimit: 80, minDelayMs: 3000 },
  });

  it('has the server make a sender in the user’s name, chooses it, and takes its limits', async () => {
    const { server, from } = await open();
    let sent: unknown;
    server.on('POST /api/senders', (init) => {
      sent = JSON.parse(init.body as string);
      return jsonResponse(201, { success: true, data: NEW });
    });

    await userEvent.click(from);
    await userEvent.click(await screen.findByRole('menuitem', { name: 'Add sender' }));

    await waitFor(() => expect(from).toHaveAccessibleName('From fresh.box@ethereal.email'));
    expect(sent).toEqual({ displayName: TEST_USER.name });
    expect(delay()).toHaveValue(3);
    expect(hourlyLimit()).toHaveValue(80);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    // Offered from then on, without asking the server for the list again.
    await userEvent.click(from);
    expect(await option(/fresh\.box/)).toHaveAttribute('aria-checked', 'true');
    expect(server.count('GET /api/senders')).toBe(1);
  });

  it('says it is making a mailbox, and cannot be pressed twice, while the server works', async () => {
    const { server, from } = await open();
    server.on('POST /api/senders', () => new Promise<Response>(() => {}));
    await userEvent.click(from);

    await userEvent.click(await screen.findByRole('menuitem', { name: 'Add sender' }));

    const pending = await screen.findByRole('menuitem', { name: 'Creating a mailbox…' });
    expect(pending).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(pending);
    expect(server.count('POST /api/senders')).toBe(1);
  });

  it.each([
    [409, 'CONFLICT', 'You already have 20 senders, which is the most allowed.'],
    [502, 'MAILBOX_PROVIDER_ERROR', 'Ethereal could not create a mailbox. Please try again.'],
    [
      503,
      'NOT_CONFIGURED',
      'New senders cannot be created: mailbox provisioning is not configured.',
    ],
  ])(
    'says why when the server answers %i, and leaves the sender as it was',
    async (status, code, message) => {
      const { server, from } = await open();
      server.on('POST /api/senders', () =>
        jsonResponse(status, { success: false, error: { code, message } }),
      );
      await userEvent.click(from);

      await userEvent.click(await screen.findByRole('menuitem', { name: 'Add sender' }));

      expect(await within(screen.getByRole('menu')).findByRole('alert')).toHaveTextContent(message);
      expect(screen.getByRole('menuitem', { name: 'Add sender' })).toBeInTheDocument();
      expect(from).toHaveTextContent('maud.kessler@ethereal.email');
    },
  );

  it('is the only thing offered to a user with no sender that can send', async () => {
    const { from } = await open([RETIRED]);

    expect(from).toHaveAccessibleName('From Choose a sender');
    expect(delay()).toHaveValue(null);

    await userEvent.click(from);

    expect(await screen.findByRole('menuitem', { name: 'Add sender' })).toBeInTheDocument();
    expect(screen.queryByRole('menuitemradio')).not.toBeInTheDocument();
  });
});

describe('the message field in the form', () => {
  it('asks for a message once the field has been left empty', async () => {
    await open();
    const field = screen.getByRole('textbox', { name: 'Message' });

    act(() => {
      messageEditor().commands.focus();
    });
    act(() => {
      messageEditor().commands.blur();
    });
    fireEvent.blur(field);

    expect(await screen.findByText('Write a message')).toBeInTheDocument();
    expect(field).toHaveAccessibleDescription('Write a message');
  });

  it('counts a written message as work that leaving would lose', async () => {
    const { router } = await open();
    writeMessage('Hello Ada');

    await userEvent.click(screen.getByRole('link', { name: 'Back' }));

    expect(await screen.findByRole('alertdialog', { name: 'Discard this email?' })).toBeVisible();
    expect(router.state.location.pathname).toBe('/compose');
  });
});
