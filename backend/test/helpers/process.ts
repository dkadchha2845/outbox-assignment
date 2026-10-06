import { spawn, type ChildProcess } from 'node:child_process';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';

const backendRoot = fileURLToPath(new URL('../../', import.meta.url));

/** Asks the operating system for a port nothing is listening on. */
export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createServer();
    probe.once('error', reject);
    probe.listen(0, '127.0.0.1', () => {
      const address = probe.address();
      probe.close(() => {
        if (address && typeof address === 'object') resolve(address.port);
        else reject(new Error('Could not determine a free port.'));
      });
    });
  });
}

export interface RunningProcess {
  child: ChildProcess;
  /** Everything written to stdout and stderr so far. */
  output: () => string;
  /** Resolves when the output contains the text; rejects on timeout or early exit. */
  waitForOutput: (text: string, timeoutMs?: number) => Promise<void>;
  /** Resolves with the exit code (or the signal name if killed by one). */
  exited: Promise<number | string>;
}

/**
 * Starts a backend entry point (for example `src/server.ts`) as a real,
 * separate operating-system process. Tests that kill and restart processes
 * need this: nothing in-process can stand in for a crash.
 */
export function startProcess(entry: string, env: Record<string, string>): RunningProcess {
  const child = spawn(process.execPath, ['--import', 'tsx', entry], {
    cwd: backendRoot,
    env: { ...process.env, ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });

  let buffer = '';
  const listeners = new Set<() => void>();
  const append = (chunk: Buffer): void => {
    buffer += chunk.toString('utf8');
    listeners.forEach((notify) => notify());
  };
  child.stdout.on('data', append);
  child.stderr.on('data', append);

  const exited = new Promise<number | string>((resolve) => {
    child.once('exit', (code, signal) => resolve(code ?? signal ?? 'unknown'));
  });

  const waitForOutput = (text: string, timeoutMs = 15_000): Promise<void> =>
    new Promise((resolve, reject) => {
      const check = (): void => {
        if (!buffer.includes(text)) return;
        cleanup();
        resolve();
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`Timed out waiting for "${text}". Output so far:\n${buffer}`));
      }, timeoutMs);
      const onExit = (): void => {
        cleanup();
        reject(new Error(`Process exited before printing "${text}". Output:\n${buffer}`));
      };
      const cleanup = (): void => {
        clearTimeout(timer);
        listeners.delete(check);
        child.off('exit', onExit);
      };
      listeners.add(check);
      child.once('exit', onExit);
      check();
    });

  return { child, output: () => buffer, waitForOutput, exited };
}
