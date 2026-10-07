import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { loginErrorMessage } from '../lib/login-errors';
import { fakeApiWithSession, renderApp } from '../test/app';

const open = async (address = '/login') => {
  const server = fakeApiWithSession(null);
  const app = renderApp(address);
  await screen.findByRole('heading', { level: 1, name: 'Login' });
  return { server, ...app };
};

describe('the login page', () => {
  it('shows the card: a title and one way to sign in', async () => {
    await open();

    expect(screen.getByRole('heading', { level: 1, name: 'Login' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Login with Google' })).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('starts the real sign-in: a link to the API, which the browser follows', async () => {
    await open();

    const link = screen.getByRole('link', { name: 'Login with Google' });

    expect(link).toHaveAttribute('href', '/auth/google');
    // A navigation, not something this page does in JavaScript.
    expect(link.tagName).toBe('A');
    expect(link).not.toHaveAttribute('target');
  });

  it('has no email or password field: there is nothing behind one', async () => {
    await open();

    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByLabelText(/password/i)).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /login/i })).not.toBeInTheDocument();
  });

  it('makes no request of its own beyond asking who is signed in', async () => {
    const { server } = await open();

    expect(server.requests).toEqual(['GET /api/auth/me']);
  });
});

describe('a sign-in that was refused', () => {
  it.each([
    ['access_denied', /cancelled/],
    ['oauth_state_mismatch', /did not start in this browser/],
    ['login_expired', /expired/],
    ['email_not_verified', /has not verified/],
    ['account_conflict', /different Google account/],
    ['oauth_failed', /did not confirm/],
    ['not_configured', /not set up/],
    ['server_error', /our side/],
  ])('says why for ?error=%s', async (code, expected) => {
    await open(`/login?error=${code}`);

    expect(screen.getByRole('alert')).toHaveTextContent(expected);
    // And still offers the way to try again.
    expect(screen.getByRole('link', { name: 'Login with Google' })).toBeInTheDocument();
  });

  it('gives a general message for a code it does not know', async () => {
    await open('/login?error=something_new');

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Sign-in did not complete. Please try again.',
    );
  });

  it.each([
    'Your account is locked. Call 555-0100 to restore it.',
    '<img src=x onerror=alert(1)>',
    'constructor',
    '__proto__',
    'toString',
  ])('never shows what the address says: ?error=%s', async (planted) => {
    await open(`/login?error=${encodeURIComponent(planted)}`);

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Sign-in did not complete. Please try again.');
    expect(document.body).not.toHaveTextContent('555-0100');
    expect(document.querySelector('img[src="x"]')).toBeNull();
  });

  it('shows nothing for an empty error', async () => {
    await open('/login?error=');

    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });
});

describe('loginErrorMessage', () => {
  it('has a message for every code the API sends (docs/AUTH.md)', () => {
    const codes = [
      'not_configured',
      'access_denied',
      'oauth_state_mismatch',
      'login_expired',
      'email_not_verified',
      'account_conflict',
      'oauth_failed',
      'server_error',
    ];
    const messages = codes.map((code) => loginErrorMessage(code));

    expect(
      messages.every((message) => message && !message.startsWith('Sign-in did not complete')),
    ).toBe(true);
    expect(new Set(messages).size).toBe(codes.length);
  });

  it('is null when there is no code', () => {
    expect(loginErrorMessage(null)).toBeNull();
  });
});
