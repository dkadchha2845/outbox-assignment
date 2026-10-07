import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { accessibilityViolations } from '../../test/a11y';
import { ToastProvider, useToast } from './Toast';

function Button({ description }: { description?: string }) {
  const toast = useToast();
  return (
    <button type="button" onClick={() => toast({ title: '250 emails scheduled', description })}>
      Do it
    </button>
  );
}

describe('a toast', () => {
  it('shows its title, and its second line when it has one', async () => {
    render(
      <ToastProvider>
        <Button description="The first goes out at 10:00 AM." />
      </ToastProvider>,
    );

    await userEvent.click(screen.getByRole('button', { name: 'Do it' }));

    expect(await screen.findByText('250 emails scheduled')).toBeInTheDocument();
    expect(screen.getByText('The first goes out at 10:00 AM.')).toBeInTheDocument();
    expect(await accessibilityViolations()).toEqual([]);
  });

  it('has no empty second line when it was given none', async () => {
    render(
      <ToastProvider>
        <Button />
      </ToastProvider>,
    );

    await userEvent.click(screen.getByRole('button', { name: 'Do it' }));

    const title = await screen.findByText('250 emails scheduled');
    expect(title.parentElement?.children).toHaveLength(1);
  });

  it('shows each one when several are raised, and they do not replace one another', async () => {
    render(
      <ToastProvider>
        <Button />
      </ToastProvider>,
    );
    const button = screen.getByRole('button', { name: 'Do it' });

    await userEvent.click(button);
    await userEvent.click(button);

    expect(await screen.findAllByText('250 emails scheduled')).toHaveLength(2);
  });

  it('cannot be raised outside its provider, and says why', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});

    expect(() => render(<Button />)).toThrow('useToast must be used inside ToastProvider');
  });
});
