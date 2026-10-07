import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { paths } from '../../lib/paths';
import { fakeApiWithSession, jsonResponse, ok, renderApp } from '../../test/app';
import { anEmail, aPage, aSender } from '../../test/fixtures';

const SENDER = aSender();
const OTHER = aSender({
  id: '0192f3a1-0000-7000-8000-0000000000bb',
  email: 'second.sender@ethereal.email',
  isDefault: false,
});

/** The application at `path`, signed in, recording what the search endpoint is asked. */
const open = async (path: string = paths.scheduled) => {
  const server = fakeApiWithSession();
  const searches: URLSearchParams[] = [];
  server.on('GET /api/emails/counts', () => ok({ scheduled: 2, sent: 0, failed: 0 }));
  server.on('GET /api/senders', () => ok([SENDER, OTHER]));
  server.on('GET /api/emails/scheduled', () => jsonResponse(200, aPage([anEmail()])));
  server.on('GET /api/emails/sent', () => jsonResponse(200, aPage([])));
  server.on('GET /api/search/emails', (_init, query) => {
    searches.push(query);
    return jsonResponse(200, aPage([anEmail({ subject: 'Found' })]));
  });
  const app = renderApp(path);
  const trigger = await screen.findByRole('button', { name: /^Filter/ });
  return { server, searches, trigger, user: userEvent.setup(), ...app };
};
const popover = () => screen.findByRole('dialog', { name: 'Filters' });
const search = (router: { state: { location: { search: string } } }) =>
  new URLSearchParams(router.state.location.search);

describe('the filter popover', () => {
  it('opens from the funnel with a sender and two days to choose, all empty', async () => {
    const { trigger, user } = await open();
    expect(trigger).toHaveAccessibleName('Filter');

    await user.click(trigger);
    const box = await popover();

    expect(within(box).getByRole('heading', { name: 'Filters' })).toBeInTheDocument();
    const sender = within(box).getByRole('combobox', { name: 'Sender' });
    expect(
      within(sender)
        .getAllByRole('option')
        .map((option) => option.textContent),
    ).toEqual(['Any sender', SENDER.email, OTHER.email]);
    expect(sender).toHaveValue('');
    expect(within(box).getByLabelText('From day')).toHaveValue('');
    expect(within(box).getByLabelText('To day')).toHaveValue('');
    // Nothing is set, so there is nothing to clear.
    expect(within(box).queryByRole('button', { name: 'Clear filters' })).not.toBeInTheDocument();
  });

  it('writes the choice to the address on Done, and the list is fetched as a search for it', async () => {
    const { trigger, user, router, searches } = await open(`${paths.scheduled}?q=acme&page=3`);
    await waitFor(() => expect(searches).toHaveLength(1));

    await user.click(trigger);
    const box = await popover();
    await user.selectOptions(within(box).getByRole('combobox', { name: 'Sender' }), OTHER.id);
    await user.type(within(box).getByLabelText('From day'), '2026-10-01');
    await user.type(within(box).getByLabelText('To day'), '2026-10-07');
    // Not while the form is being filled in.
    expect(search(router).has('senderId')).toBe(false);

    await user.click(within(box).getByRole('button', { name: 'Done' }));

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const address = search(router);
    expect(address.get('senderId')).toBe(OTHER.id);
    expect(address.get('from')).toBe('2026-10-01');
    expect(address.get('to')).toBe('2026-10-07');
    // The search is kept; page 3 of one list is not page 3 of another.
    expect(address.get('q')).toBe('acme');
    expect(address.has('page')).toBe(false);

    await waitFor(() => expect(searches).toHaveLength(2));
    const asked = searches[1];
    expect(asked?.get('senderId')).toBe(OTHER.id);
    // Whole days, in the reader's time zone (UTC in tests).
    expect(asked?.get('from')).toBe('2026-10-01T00:00:00.000Z');
    expect(asked?.get('to')).toBe('2026-10-07T23:59:59.999Z');
    expect(asked?.get('q')).toBe('acme');
    expect(await screen.findByRole('link', { name: 'Found' })).toBeInTheDocument();
  });

  it('shows on the funnel that filters are set, and starts from them when opened again', async () => {
    const { trigger, user } = await open(`${paths.scheduled}?senderId=${OTHER.id}&from=2026-10-01`);
    expect(trigger).toHaveAccessibleName('Filter: 2 active');

    await user.click(trigger);
    const box = await popover();

    expect(within(box).getByRole('combobox', { name: 'Sender' })).toHaveValue(OTHER.id);
    expect(within(box).getByLabelText('From day')).toHaveValue('2026-10-01');
    expect(within(box).getByLabelText('To day')).toHaveValue('');
  });

  it.each([
    [
      'Cancel',
      (user: ReturnType<typeof userEvent.setup>, box: HTMLElement) =>
        user.click(within(box).getByRole('button', { name: 'Cancel' })),
    ],
    ['Escape', (user: ReturnType<typeof userEvent.setup>) => user.keyboard('{Escape}')],
  ])('%s throws the edits away and returns to the funnel', async (_name, dismiss) => {
    const { trigger, user, router } = await open(`${paths.scheduled}?from=2026-10-01`);
    await user.click(trigger);
    const box = await popover();
    await user.selectOptions(within(box).getByRole('combobox', { name: 'Sender' }), OTHER.id);

    await dismiss(user, box);

    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    expect(router.state.location.search).toBe('?from=2026-10-01');
    expect(trigger).toHaveFocus();
    // And they are gone from the form too.
    await user.click(trigger);
    expect(within(await popover()).getByRole('combobox', { name: 'Sender' })).toHaveValue('');
  });

  it('Clear filters removes all three and leaves the search', async () => {
    const { trigger, user, router } = await open(
      `${paths.scheduled}?q=acme&senderId=${OTHER.id}&from=2026-10-01&to=2026-10-07`,
    );
    expect(trigger).toHaveAccessibleName('Filter: 3 active');

    await user.click(trigger);
    await user.click(within(await popover()).getByRole('button', { name: 'Clear filters' }));

    await waitFor(() => expect(router.state.location.search).toBe('?q=acme'));
    expect(trigger).toHaveAccessibleName('Filter');
  });

  it('refuses a range that ends before it starts, and says so', async () => {
    const { trigger, user, router } = await open();
    await user.click(trigger);
    const box = await popover();
    await user.type(within(box).getByLabelText('To day'), '2026-10-01');
    await user.type(within(box).getByLabelText('From day'), '2026-10-07');

    await user.click(within(box).getByRole('button', { name: 'Done' }));

    expect(within(box).getByRole('alert')).toHaveTextContent('The last day is before the first.');
    expect(within(box).getByLabelText('To day')).toBeInvalid();
    expect(screen.getByRole('dialog', { name: 'Filters' })).toBeInTheDocument();
    expect(router.state.location.search).toBe('');
  });

  it('with no filter and no search, the list is the list: the search endpoint is not asked', async () => {
    const { server, searches } = await open();

    expect(await screen.findByRole('link', { name: 'Meeting follow-up' })).toBeInTheDocument();
    expect(searches).toHaveLength(0);
    expect(server.count('GET /api/emails/scheduled')).toBe(1);
  });
});
