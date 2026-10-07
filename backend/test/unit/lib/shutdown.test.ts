import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  closeHttpServer,
  registerShutdown,
  shutdownLogger,
  type ShutdownEvent,
} from '../../../src/lib/shutdown.js';
import type { AppLogger } from '../../../src/lib/logger.js';

/**
 * The shutdown sequence, without ending the test process: the signal handlers
 * are captured as they are registered, and `process.exit` is recorded and not
 * obeyed. The real thing, a process that is sent SIGTERM, is in the
 * integration tests of the two entry points.
 */
type Handler = () => void;
let handlers: Map<string, Handler>;
let exits: (number | string | null | undefined)[];

beforeEach(() => {
  handlers = new Map();
  exits = [];
  vi.spyOn(process, 'once').mockImplementation(((signal: string, handler: Handler) => {
    handlers.set(signal, handler);
    return process;
  }) as typeof process.once);
  vi.spyOn(process, 'exit').mockImplementation(((code?: number | string | null) => {
    exits.push(code);
  }) as typeof process.exit);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  // A failing step sets it, which is the point; it must not become this test run's result.
  process.exitCode = undefined;
});

const signal = (name: 'SIGTERM' | 'SIGINT'): void => {
  const handler = handlers.get(name);
  if (!handler) throw new Error(`No handler was registered for ${name}`);
  handler();
};
/** Lets the awaited steps of the shutdown run to the end. */
const settled = async (): Promise<void> => {
  for (let turn = 0; turn < 20; turn += 1) await Promise.resolve();
};

describe('registerShutdown', () => {
  it('listens for SIGTERM and SIGINT, and does nothing until one arrives', () => {
    const ran: string[] = [];
    registerShutdown({
      steps: [{ name: 'a', run: () => Promise.resolve(void ran.push('a')) }],
      timeoutMs: 1000,
      onEvent: () => {},
    });

    expect([...handlers.keys()].sort()).toEqual(['SIGINT', 'SIGTERM']);
    expect(ran).toEqual([]);
    expect(exits).toEqual([]);
  });

  it('runs the steps in order, each after the one before has finished, and exits 0', async () => {
    const order: string[] = [];
    const events: ShutdownEvent[] = [];
    let releaseFirst: () => void = () => {};
    registerShutdown({
      steps: [
        {
          name: 'stop accepting work',
          run: () =>
            new Promise<void>((resolve) => {
              order.push('first started');
              releaseFirst = () => {
                order.push('first finished');
                resolve();
              };
            }),
        },
        { name: 'close the database', run: () => Promise.resolve(void order.push('second')) },
      ],
      timeoutMs: 1000,
      onEvent: (event) => events.push(event),
    });

    signal('SIGTERM');
    await settled();
    // The database is not closed under work that is still finishing.
    expect(order).toEqual(['first started']);
    expect(exits).toEqual([]);

    releaseFirst();
    await settled();

    expect(order).toEqual(['first started', 'first finished', 'second']);
    expect(events).toEqual([{ type: 'started', signal: 'SIGTERM' }, { type: 'completed' }]);
    expect(exits).toEqual([0]);
  });

  it('reports a step that fails, still runs the rest, and exits 1', async () => {
    const ran: string[] = [];
    const events: ShutdownEvent[] = [];
    const broken = new Error('redis is already gone');
    registerShutdown({
      steps: [
        { name: 'close the queue', run: () => Promise.reject(broken) },
        { name: 'close the database', run: () => Promise.resolve(void ran.push('database')) },
      ],
      timeoutMs: 1000,
      onEvent: (event) => events.push(event),
    });

    signal('SIGINT');
    await settled();

    expect(ran).toEqual(['database']);
    expect(events).toEqual([
      { type: 'started', signal: 'SIGINT' },
      { type: 'step-failed', step: 'close the queue', error: broken },
      { type: 'completed' },
    ]);
    expect(exits).toEqual([1]);
  });

  it('ignores a second signal while it is shutting down', async () => {
    let runs = 0;
    const events: ShutdownEvent[] = [];
    registerShutdown({
      steps: [{ name: 'only', run: () => Promise.resolve(void (runs += 1)) }],
      timeoutMs: 1000,
      onEvent: (event) => events.push(event),
    });

    signal('SIGTERM');
    signal('SIGINT');
    signal('SIGTERM');
    await settled();

    expect(runs).toBe(1);
    expect(events.filter((event) => event.type === 'started')).toHaveLength(1);
    expect(exits).toEqual([0]);
  });

  it('exits 1 when a step is still running after the time limit, and says so', async () => {
    vi.useFakeTimers();
    const events: ShutdownEvent[] = [];
    registerShutdown({
      steps: [{ name: 'never finishes', run: () => new Promise<void>(() => {}) }],
      timeoutMs: 5000,
      onEvent: (event) => events.push(event),
    });

    signal('SIGTERM');
    await vi.advanceTimersByTimeAsync(4999);
    expect(exits).toEqual([]);

    await vi.advanceTimersByTimeAsync(1);

    expect(events).toEqual([{ type: 'started', signal: 'SIGTERM' }, { type: 'timed-out' }]);
    expect(exits).toEqual([1]);
  });

  it('does not let the time limit fire after a shutdown that finished in time', async () => {
    vi.useFakeTimers();
    const events: ShutdownEvent[] = [];
    registerShutdown({
      steps: [{ name: 'quick', run: () => Promise.resolve() }],
      timeoutMs: 5000,
      onEvent: (event) => events.push(event),
    });

    signal('SIGTERM');
    await vi.advanceTimersByTimeAsync(60_000);

    expect(events.map((event) => event.type)).toEqual(['started', 'completed']);
    expect(exits).toEqual([0]);
  });
});

describe('closeHttpServer', () => {
  it('stops accepting connections and resolves', async () => {
    const server = createServer((_req, res) => res.end('ok'));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const { port } = server.address() as AddressInfo;
    expect((await fetch(`http://127.0.0.1:${port}/`)).status).toBe(200);

    await closeHttpServer(server);

    expect(server.listening).toBe(false);
    await expect(fetch(`http://127.0.0.1:${port}/`)).rejects.toThrow();
  });

  it('rejects for a server that was not listening', async () => {
    await expect(closeHttpServer(createServer())).rejects.toThrow();
  });
});

describe('shutdownLogger', () => {
  const recordingLogger = () => {
    const lines: { level: string; fields: Record<string, unknown> }[] = [];
    let flushes = 0;
    const logger = {
      info: (fields: Record<string, unknown>) => lines.push({ level: 'info', fields }),
      error: (fields: Record<string, unknown>) => lines.push({ level: 'error', fields }),
      flush: () => {
        flushes += 1;
      },
    } as unknown as AppLogger;
    return { logger, lines, flushes: () => flushes };
  };

  it('logs each stage under its event name, failures as errors', () => {
    const { logger, lines } = recordingLogger();
    const log = shutdownLogger(logger);
    const error = new Error('boom');

    log({ type: 'started', signal: 'SIGTERM' });
    log({ type: 'step-failed', step: 'close the queue', error });
    log({ type: 'completed' });
    log({ type: 'timed-out' });

    expect(lines).toEqual([
      { level: 'info', fields: { event: 'SHUTDOWN_STARTED', signal: 'SIGTERM' } },
      {
        level: 'error',
        fields: { event: 'SHUTDOWN_STEP_FAILED', step: 'close the queue', err: error },
      },
      { level: 'info', fields: { event: 'SHUTDOWN_COMPLETED' } },
      { level: 'error', fields: { event: 'SHUTDOWN_TIMED_OUT' } },
    ]);
  });

  it('flushes the log at the two points after which the process ends', () => {
    const { logger, flushes } = recordingLogger();
    const log = shutdownLogger(logger);

    log({ type: 'started', signal: 'SIGINT' });
    expect(flushes()).toBe(0);
    log({ type: 'completed' });
    expect(flushes()).toBe(1);
    log({ type: 'timed-out' });
    expect(flushes()).toBe(2);
  });
});
