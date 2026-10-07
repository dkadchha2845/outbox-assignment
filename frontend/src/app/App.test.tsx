import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { App } from './App';

describe('the application', () => {
  it('renders', () => {
    render(<App />);

    expect(screen.getByRole('heading', { level: 1, name: 'ReachInbox' })).toBeInTheDocument();
  });
});
