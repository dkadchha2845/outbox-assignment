import { act, fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { fakeApiWithSession, jsonResponse, ok, renderApp, type FakeApi } from '../test/app';
import { aPage, aSender } from '../test/fixtures';
import type { Sender } from '../types/api';

/** A backend with these senders and no emails. */
function serverWith(senders: Sender[]): FakeApi {
  const server = fakeApiWithSession();
  server.on('GET /api/senders', () => ok(senders));
  server.on('GET /api/emails/scheduled', () => jsonResponse(200, aPage([])));
  server.on('GET /api/emails/sent', () => jsonResponse(200, aPage([])));
  return server;
}

/** Compose, opened by a signed-in user with these senders. */
async function open(senders: Sender[] = [aSender()]) {
  const server = serverWith(senders);
  const app = renderApp('/compose');
  await screen.findByRole('textbox', { name: 'Subject' });
  return { server, ...app };
}
const subject = () => screen.getByRole('textbox', { name: 'Subject' });
const delay = () => screen.getByRole('spinbutton', { name: 'Delay between 2 emails' });
const hourlyLimit = () => screen.getByRole('spinbutton', { name: 'Hourly Limit' });

describe('the Compose page', () => {
  it('is a page of its own with the Figma’s title, back arrow, and Send', async () => {
    await open();

    expect(
      screen.getByRole('heading', { level: 1, name: 'Compose New Email' }),
    ).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back' })).toHaveAttribute('href', '/scheduled');
    expect(screen.getByRole('button', { name: 'Send' })).toHaveAttribute('type', 'submit');
    expect(screen.queryByRole('complementary', { name: 'Sidebar' })).not.toBeInTheDocument();
  });

  it('has every field of the Figma, each with its label', async () => {
    await open();

    expect(screen.getByRole('button', { name: /^From/ })).toHaveTextContent(
      'maud.kessler@ethereal.email',
    );
    expect(screen.getByRole('textbox', { name: 'To' })).toHaveAttribute(
      'placeholder',
      'recipient@example.com',
    );
    expect(subject()).toHaveAttribute('placeholder', 'Subject');
    expect(delay()).toHaveAttribute('placeholder', '00');
    expect(hourlyLimit()).toHaveAttribute('placeholder', '00');
    // Drawn by the stylesheet from this attribute: it is not text in the message.
    expect(
      screen.getByRole('textbox', { name: 'Message' }).querySelector('[data-placeholder]'),
    ).toHaveAttribute('data-placeholder', 'Type Your Reply...');
  });

  it('starts the two numbers at the default sender’s own limits', async () => {
    await open([
      aSender({ id: 'other', isDefault: false, limits: { hourlyLimit: 50, minDelayMs: 9000 } }),
      aSender({ limits: { hourlyLimit: 120, minDelayMs: 2500 } }),
    ]);

    expect(delay()).toHaveValue(2.5);
    expect(hourlyLimit()).toHaveValue(120);
  });

  it('starts from a sender that can send when the default one is switched off', async () => {
    await open([
      aSender({ isActive: false }),
      aSender({ id: 'second', email: 'second@ethereal.email', isDefault: false }),
    ]);

    expect(screen.getByRole('button', { name: /^From/ })).toHaveTextContent(
      'second@ethereal.email',
    );
  });

  it('shows grey shapes, and says it is loading, until the senders are here', async () => {
    const server = fakeApiWithSession();
    server.on('GET /api/senders', () => new Promise<Response>(() => {}));
    renderApp('/compose');

    expect(await screen.findByText('Loading the form…')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Compose New Email' })).toBeInTheDocument();
    expect(screen.queryByRole('textbox', { name: 'Subject' })).not.toBeInTheDocument();
  });

  it('says so, and offers Retry, when the senders cannot be loaded', async () => {
    const server = fakeApiWithSession();
    server.on('GET /api/senders', () =>
      jsonResponse(503, {
        success: false,
        error: { code: 'SERVICE_UNAVAILABLE', message: 'The database is not reachable.' },
      }),
    );
    renderApp('/compose');

    expect(await screen.findByRole('alert')).toHaveTextContent('Could not load your senders');

    server.on('GET /api/senders', () => ok([aSender()]));
    await userEvent.click(screen.getByRole('button', { name: 'Retry' }));

    expect(await screen.findByRole('textbox', { name: 'Subject' })).toBeInTheDocument();
  });
});

describe('what the Compose form says about a field', () => {
  it('asks for a subject once the field has been left empty', async () => {
    await open();

    await userEvent.click(subject());
    await userEvent.tab();

    expect(await screen.findByText('Enter a subject')).toBeInTheDocument();
    expect(subject()).toHaveAttribute('aria-invalid', 'true');
    expect(subject()).toHaveAccessibleDescription('Enter a subject');
  });

  it('takes the message away as soon as the field is put right', async () => {
    await open();
    await userEvent.click(subject());
    await userEvent.tab();
    await screen.findByText('Enter a subject');

    await userEvent.type(subject(), 'Meeting follow-up');

    await waitFor(() => expect(screen.queryByText('Enter a subject')).not.toBeInTheDocument());
    expect(subject()).toHaveAttribute('aria-invalid', 'false');
  });

  it('says nothing about a field the user has not been in yet', async () => {
    await open();

    await userEvent.type(delay(), '5');

    expect(screen.queryByText('Enter a subject')).not.toBeInTheDocument();
  });

  it('asks for a number when a number box is emptied', async () => {
    await open();

    await userEvent.clear(delay());
    await userEvent.tab();
    await userEvent.clear(hourlyLimit());
    await userEvent.tab();

    expect(await screen.findByText('Enter the delay in seconds')).toBeInTheDocument();
    expect(await screen.findByText('Enter how many emails an hour')).toBeInTheDocument();
    expect(delay()).toHaveAttribute('aria-invalid', 'true');
  });
});

describe('leaving the Compose page', () => {
  const dialog = () => screen.findByRole('alertdialog', { name: 'Discard this email?' });

  it('goes straight back when nothing has been written', async () => {
    const { router } = await open();

    await userEvent.click(screen.getByRole('link', { name: 'Back' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/scheduled'));
    expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument();
  });

  it('does not count a changed number as something written', async () => {
    const { router } = await open();
    await userEvent.clear(delay());
    await userEvent.type(delay(), '30');

    await userEvent.click(screen.getByRole('link', { name: 'Back' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/scheduled'));
  });

  it('asks first when there is something to lose, and stays on "Keep writing"', async () => {
    const { router } = await open();
    await userEvent.type(subject(), 'Meeting follow-up');

    await userEvent.click(screen.getByRole('link', { name: 'Back' }));

    expect(await dialog()).toHaveTextContent('what you have written will be lost');
    expect(router.state.location.pathname).toBe('/compose');

    await userEvent.click(screen.getByRole('button', { name: 'Keep writing' }));

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(router.state.location.pathname).toBe('/compose');
    expect(subject()).toHaveValue('Meeting follow-up');
  });

  it('leaves on "Discard"', async () => {
    const { router } = await open();
    await userEvent.type(subject(), 'Meeting follow-up');
    await userEvent.click(screen.getByRole('link', { name: 'Back' }));

    await userEvent.click(await screen.findByRole('button', { name: 'Discard' }));

    await waitFor(() => expect(router.state.location.pathname).toBe('/scheduled'));
  });

  it('stays, with the work kept, when the question is closed with Escape', async () => {
    const { router } = await open();
    await userEvent.type(subject(), 'Meeting follow-up');
    await userEvent.click(screen.getByRole('link', { name: 'Back' }));
    await dialog();

    await userEvent.keyboard('{Escape}');

    await waitFor(() => expect(screen.queryByRole('alertdialog')).not.toBeInTheDocument());
    expect(router.state.location.pathname).toBe('/compose');
    expect(subject()).toHaveValue('Meeting follow-up');
  });

  it('asks on the browser’s Back button too', async () => {
    serverWith([aSender()]);
    const { router } = renderApp('/scheduled');
    // From the list to Compose, so that there is somewhere to go back to.
    await act(() => router.navigate('/compose'));
    await userEvent.type(await screen.findByRole('textbox', { name: 'Subject' }), 'Hello');

    await act(() => router.navigate(-1));

    expect(await dialog()).toBeInTheDocument();
    expect(router.state.location.pathname).toBe('/compose');
  });

  it('has the browser ask before the tab is closed, but only when there is something to lose', async () => {
    await open();
    const closing = () => {
      const event = new Event('beforeunload', { cancelable: true });
      fireEvent(window, event);
      return event.defaultPrevented;
    };

    expect(closing()).toBe(false);

    await userEvent.type(subject(), 'Hello');

    await waitFor(() => expect(closing()).toBe(true));
  });

  it('goes back to the list whose Compose button opened it', async () => {
    serverWith([aSender()]);
    renderApp('/sent?status=failed');

    await userEvent.click(await screen.findByRole('link', { name: 'Compose' }));
    await screen.findByRole('textbox', { name: 'Subject' });

    expect(screen.getByRole('link', { name: 'Back' })).toHaveAttribute(
      'href',
      '/sent?status=failed',
    );
  });

  it('goes back to the list the user opened Compose from', async () => {
    serverWith([aSender()]);
    const { router } = renderApp('/sent');
    await act(() => router.navigate('/compose', { state: { from: '/sent?status=failed' } }));
    await screen.findByRole('textbox', { name: 'Subject' });

    expect(screen.getByRole('link', { name: 'Back' })).toHaveAttribute(
      'href',
      '/sent?status=failed',
    );
  });
});
