import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from './App';

describe('the application', () => {
  it('starts, and shows the page for the address it was opened at', async () => {
    window.history.replaceState(null, '', '/sent');

    render(<App />);

    expect(await screen.findByRole('heading', { level: 1, name: 'Sent' })).toBeInTheDocument();
  });
});
