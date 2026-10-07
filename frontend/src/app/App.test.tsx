import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { fakeApiWithSession } from '../test/app';
import { App } from './App';

describe('the application', () => {
  it('starts, and shows the page for the address it was opened at', async () => {
    fakeApiWithSession();
    window.history.replaceState(null, '', '/sent');

    render(<App />);

    expect(await screen.findByRole('heading', { level: 1, name: 'Sent' })).toBeInTheDocument();
  });

  it('shows the login page to a visitor who is not signed in, whatever address they opened', async () => {
    fakeApiWithSession(null);
    window.history.replaceState(null, '', '/sent');

    render(<App />);

    expect(await screen.findByRole('heading', { level: 1, name: 'Login' })).toBeInTheDocument();
    expect(window.location.pathname).toBe('/login');
  });
});
