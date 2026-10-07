import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { paths } from '../lib/paths';
import { fakeApiWithSession, jsonResponse, ok, renderApp } from './app';
import { anEmail, aPage, aSender, aSlackConnection } from './fixtures';

/** The mail view, signed in, with two rows, two pages, and Slack connected. */
const open = async () => {
  const server = fakeApiWithSession();
  server.on('GET /api/emails/counts', () => ok({ scheduled: 12, sent: 785, failed: 0 }));
  server.on('GET /api/senders', () => ok([aSender()]));
  server.on('GET /api/slack/status', () => ok(aSlackConnection()));
  server.on('GET /api/emails/scheduled', () =>
    jsonResponse(
      200,
      aPage([anEmail({ subject: 'First' }), anEmail({ subject: 'Second' })], { total: 60 }),
    ),
  );
  renderApp(paths.scheduled);
  await screen.findByRole('link', { name: 'Second' });
  await screen.findByRole('button', { name: 'Disconnect' });
  return userEvent.setup();
};

const focused = () => document.activeElement as HTMLElement;
/** What the focused control is called: its label if it has one, its text if not. */
const nameOfFocused = (): string => {
  const element = focused();
  const labelled =
    element.getAttribute('aria-label') ??
    (element instanceof HTMLInputElement || element instanceof HTMLSelectElement
      ? element.labels?.[0]?.textContent
      : null);
  return (labelled ?? element.textContent ?? '').replace(/\s+/g, ' ').trim();
};

describe('the keyboard, on a mail view', () => {
  it('reaches every control with Tab, in the order of the page, and each has a name', async () => {
    const user = await open();
    const names: string[] = [];

    for (let presses = 0; presses < 40; presses += 1) {
      await user.tab();
      if (focused() === document.body) break;
      names.push(nameOfFocused());
    }

    expect(names).toEqual([
      'ReachInbox home',
      'Account menu',
      'Compose',
      'Scheduled 12',
      'Sent 785',
      'Send test message',
      'Disconnect',
      'Search scheduled emails',
      'Filter',
      'Refresh',
      'First',
      'Second',
      'Next page',
    ]);
  });
});

describe('a dialog', () => {
  it('takes the focus, keeps Tab and Shift+Tab inside it, and gives the focus back', async () => {
    const user = await open();
    const opener = screen.getByRole('button', { name: 'Disconnect' });
    opener.focus();

    await user.keyboard('{Enter}');
    const dialog = await screen.findByRole('alertdialog', { name: 'Disconnect Slack?' });
    await waitFor(() => expect(dialog).toContainElement(focused()));

    const visited = new Set<string>();
    for (let presses = 0; presses < 6; presses += 1) {
      await user.tab();
      expect(dialog).toContainElement(focused());
      visited.add(nameOfFocused());
    }
    for (let presses = 0; presses < 6; presses += 1) {
      await user.tab({ shift: true });
      expect(dialog).toContainElement(focused());
    }
    // Both of its buttons, and nothing of the page behind it.
    expect([...visited].sort()).toEqual(['Cancel', 'Disconnect']);

    await user.keyboard('{Escape}');
    await waitFor(() => expect(opener).toHaveFocus());
  });
});

describe('a menu', () => {
  it('opens from the keyboard onto its first item, does not let Tab out, and gives the focus back', async () => {
    const user = await open();
    const trigger = screen.getByRole('button', { name: 'Account menu' });
    trigger.focus();

    await user.keyboard('{Enter}');
    const menu = await screen.findByRole('menu');
    await waitFor(() =>
      expect(within(menu).getByRole('menuitem', { name: 'Sign out' })).toHaveFocus(),
    );

    await user.tab();
    await user.tab({ shift: true });
    await user.keyboard('{ArrowDown}{ArrowUp}');
    expect(menu).toContainElement(focused());

    await user.keyboard('{Escape}');
    await waitFor(() => expect(trigger).toHaveFocus());
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
  });
});

describe('a popover', () => {
  it('opens from the keyboard with the focus inside, and Escape returns it to the icon', async () => {
    const user = await open();
    const funnel = screen.getByRole('button', { name: 'Filter' });
    funnel.focus();

    await user.keyboard('{Enter}');
    const popover = await screen.findByRole('dialog', { name: 'Filters' });
    await waitFor(() => expect(popover).toContainElement(focused()));

    // Its controls, in order.
    const names = [nameOfFocused()];
    for (let presses = 0; presses < 4; presses += 1) {
      await user.tab();
      names.push(nameOfFocused());
    }
    expect(names).toEqual(['Sender', 'From day', 'To day', 'Cancel', 'Done']);

    await user.keyboard('{Escape}');
    await waitFor(() => expect(funnel).toHaveFocus());
  });
});
