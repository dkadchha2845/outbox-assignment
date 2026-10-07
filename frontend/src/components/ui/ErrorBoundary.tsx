import { Component, type ReactNode } from 'react';

interface Props {
  /**
   * When this changes, the boundary forgets its error and tries its children
   * again. The shell passes the address, so that leaving a broken screen for
   * another one works.
   */
  resetKey?: string;
  children: ReactNode;
}

interface State {
  failed: boolean;
  resetKey: string | undefined;
}

/**
 * Catches an error thrown while its children render, and shows this in their
 * place. Without it a mistake in one row would unmount the whole application
 * and leave a blank page. It is put inside the shell, so the sidebar stays
 * and the user can go somewhere else.
 *
 * The error itself is not shown: it is a programming error, and its text is
 * of no use to the person looking at it. React reports it to the console.
 */
export class ErrorBoundary extends Component<Props, State> {
  override state: State = { failed: false, resetKey: this.props.resetKey };

  static getDerivedStateFromError(): Partial<State> {
    return { failed: true };
  }

  static getDerivedStateFromProps(props: Props, state: State): Partial<State> | null {
    return props.resetKey === state.resetKey ? null : { failed: false, resetKey: props.resetKey };
  }

  override render() {
    if (!this.state.failed) return this.props.children;

    return (
      <div
        role="alert"
        className="mx-auto flex max-w-sm flex-col items-center px-6 py-20 text-center"
      >
        <h2 className="text-base font-semibold text-ink">This screen could not be shown</h2>
        <p className="mt-1 text-sm text-muted">
          Something went wrong while drawing it. Your emails and schedules are not affected.
        </p>
        <button
          type="button"
          onClick={() => this.setState({ failed: false })}
          className="mt-5 inline-flex h-(--size-control) items-center rounded-full border border-primary px-6 text-sm text-primary transition-colors hover:bg-primary-tint"
        >
          Try again
        </button>
      </div>
    );
  }
}
