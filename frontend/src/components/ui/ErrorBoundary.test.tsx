import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ErrorBoundary } from './ErrorBoundary';

/** Throws while `broken.now` is true. */
const broken = { now: true };
function Fragile({ label = 'the screen' }: { label?: string }) {
  if (broken.now) throw new Error('Cannot read properties of undefined (reading "recipient")');
  return <p>{label}</p>;
}

beforeEach(() => {
  broken.now = true;
  // React reports what a boundary catches. That is right, and not wanted in the test output.
  vi.spyOn(console, 'error').mockImplementation(() => {});
});

describe('ErrorBoundary', () => {
  it('shows its children when nothing is wrong', () => {
    broken.now = false;
    render(
      <ErrorBoundary>
        <Fragile />
      </ErrorBoundary>,
    );

    expect(screen.getByText('the screen')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows a message in place of children that threw, and leaves what is outside it alone', () => {
    render(
      <>
        <nav>the sidebar</nav>
        <ErrorBoundary>
          <Fragile />
        </ErrorBoundary>
      </>,
    );

    expect(screen.getByRole('alert')).toHaveTextContent('This screen could not be shown');
    expect(screen.getByText('the sidebar')).toBeInTheDocument();
  });

  it('does not show the error’s own text', () => {
    render(
      <ErrorBoundary>
        <Fragile />
      </ErrorBoundary>,
    );

    expect(screen.getByRole('alert')).not.toHaveTextContent(/undefined|recipient/);
  });

  it('draws the children again on "Try again"', async () => {
    render(
      <ErrorBoundary>
        <Fragile />
      </ErrorBoundary>,
    );
    broken.now = false;

    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));

    expect(screen.getByText('the screen')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('shows the message again if the children still throw', async () => {
    render(
      <ErrorBoundary>
        <Fragile />
      </ErrorBoundary>,
    );

    await userEvent.click(screen.getByRole('button', { name: 'Try again' }));

    expect(screen.getByRole('alert')).toBeInTheDocument();
  });

  it('forgets the error when its reset key changes, as when the user goes to another screen', () => {
    const view = render(
      <ErrorBoundary resetKey="/scheduled">
        <Fragile />
      </ErrorBoundary>,
    );
    expect(screen.getByRole('alert')).toBeInTheDocument();
    broken.now = false;

    view.rerender(
      <ErrorBoundary resetKey="/sent">
        <Fragile label="another screen" />
      </ErrorBoundary>,
    );

    expect(screen.getByText('another screen')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('keeps the message while the reset key stays the same', () => {
    const view = render(
      <ErrorBoundary resetKey="/scheduled">
        <Fragile />
      </ErrorBoundary>,
    );
    broken.now = false;

    view.rerender(
      <ErrorBoundary resetKey="/scheduled">
        <Fragile />
      </ErrorBoundary>,
    );

    expect(screen.getByRole('alert')).toBeInTheDocument();
  });
});
