import { execFile, spawn, type ChildProcess } from 'node:child_process';
import { rm } from 'node:fs/promises';
import { createServer } from 'node:net';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach } from 'vitest';

const backendRoot = fileURLToPath(new URL('../../', import.meta.url));

/**
 * Compiles the backend into `dist/`, exactly as `npm run build` does, which
 * is also what copies the limiter's Lua script beside the compiled code. For
 * tests that run the compiled entry points.
 */
export async function buildBackend(): Promise<void> {
  // From nothing: a file left by an earlier build would stand in for one this build forgot.
  await rm(join(backendRoot, 'dist'), { recursive: true, force: true });
  await new Promise<void>((resolve, reject) => {
    execFile(
      'npm',
      ['run', 'build'],
      { cwd: backendRoot, timeout: 120_000 },
      (error, stdout, stderr) => {
        if (error) reject(new Error(`The build failed:\n${stdout}\n${stderr}`));
        else resolve();
      },
    );
  });
}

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
  // A `.ts` entry is run from source. A `.js` entry is the compiled output and
  // is run as production runs it: by Node alone, with nothing to translate it.
  const args = entry.endsWith('.js') ? [entry] : ['--import', 'tsx', entry];
  const child = spawn(process.execPath, args, {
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

/** Whether the process is still running. */
export const isRunning = (running: RunningProcess): boolean =>
  running.child.exitCode === null && running.child.signalCode === null;

/**
 * Sends a signal and waits for the process to be gone. With the default,
 * SIGKILL, the process gets no chance to clean up: this is a crash, or a
 * machine losing power, not a shutdown.
 */
export async function kill(
  running: RunningProcess,
  signal: NodeJS.Signals = 'SIGKILL',
): Promise<number | string> {
  if (isRunning(running)) running.child.kill(signal);
  return running.exited;
}

/** The lines a process has logged with the given event. */
export function loggedEvents(running: RunningProcess, event: string): Record<string, unknown>[] {
  return running
    .output()
    .split('\n')
    .filter((line) => line.includes(`"event":"${event}"`))
    .map((line) => JSON.parse(line) as Record<string, unknown>);
}

/**
 * Starts processes for a test and guarantees none of them outlives it,
 * whatever the test did or however it failed.
 */
export function useProcesses(): {
  start: (entry: string, env: Record<string, string>) => RunningProcess;
} {
  const started: RunningProcess[] = [];

  afterEach(async () => {
    await Promise.all(started.splice(0).map((running) => kill(running)));
  });

  return {
    start(entry, env) {
      const running = startProcess(entry, env);
      started.push(running);
      return running;
    },
  };
}
