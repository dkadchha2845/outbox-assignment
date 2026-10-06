import type { Server } from 'node:http';
import type { AppLogger } from './logger.js';

export interface ShutdownStep {
  name: string;
  run: () => Promise<void>;
}

export interface ShutdownOptions {
  /** Run in order. A step that throws is reported and the rest still run. */
  steps: ShutdownStep[];
  /** After this long the process exits even if a step is still running. */
  timeoutMs: number;
  onEvent: (event: ShutdownEvent) => void;
}

export type ShutdownEvent =
  | { type: 'started'; signal: string }
  | { type: 'step-failed'; step: string; error: unknown }
  | { type: 'completed' }
  | { type: 'timed-out' };

/**
 * Stops the process cleanly on SIGTERM or SIGINT: finish what is in flight,
 * release connections, exit 0. Used by both the API and the worker.
 *
 * A second signal while shutting down is ignored; the timeout is the backstop.
 */
export function registerShutdown(options: ShutdownOptions): void {
  let shuttingDown = false;

  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    options.onEvent({ type: 'started', signal });

    const timer = setTimeout(() => {
      options.onEvent({ type: 'timed-out' });
      process.exit(1);
    }, options.timeoutMs);
    timer.unref();

    for (const step of options.steps) {
      try {
        await step.run();
      } catch (error) {
        options.onEvent({ type: 'step-failed', step: step.name, error });
        process.exitCode = 1;
      }
    }

    clearTimeout(timer);
    options.onEvent({ type: 'completed' });

    // Every resource has been released in order, so the event loop would
    // normally empty and the process end by itself. Exiting explicitly makes
    // that certain: a handle left open by a library must not turn a finished
    // shutdown into a process that hangs until it is killed.
    process.exit(process.exitCode ?? 0);
  };

  process.once('SIGTERM', () => void shutdown('SIGTERM'));
  process.once('SIGINT', () => void shutdown('SIGINT'));
}

/**
 * Stops accepting connections and resolves once in-flight requests finish.
 * Idle keep-alive connections are closed at once so they cannot hold the
 * process open.
 */
export function closeHttpServer(server: Server): Promise<void> {
  return new Promise((resolve, reject) => {
    server.close((error) => {
      if (error) reject(error);
      else resolve();
    });
    server.closeIdleConnections();
  });
}

/** Writes shutdown progress to the log. */
export function shutdownLogger(logger: AppLogger): ShutdownOptions['onEvent'] {
  return (event) => {
    switch (event.type) {
      case 'started':
        logger.info({ event: 'SHUTDOWN_STARTED', signal: event.signal });
        break;
      case 'step-failed':
        logger.error({ event: 'SHUTDOWN_STEP_FAILED', step: event.step, err: event.error });
        break;
      case 'completed':
        logger.info({ event: 'SHUTDOWN_COMPLETED' });
        logger.flush();
        break;
      case 'timed-out':
        logger.error({ event: 'SHUTDOWN_TIMED_OUT' });
        logger.flush();
        break;
    }
  };
}
