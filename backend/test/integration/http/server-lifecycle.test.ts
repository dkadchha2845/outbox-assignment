import { afterEach, describe, expect, it } from 'vitest';
import { testEnv } from '../../helpers/config.js';
import { freePort, startProcess, type RunningProcess } from '../../helpers/process.js';

/**
 * Starts the real API entry point as a separate process and stops it with a
 * real signal. An in-process test cannot show that the process actually exits.
 */
describe('API process lifecycle', () => {
  let running: RunningProcess | undefined;

  afterEach(() => {
    if (running && running.child.exitCode === null) running.child.kill('SIGKILL');
  });

  it('starts, serves /health, and exits 0 on SIGTERM', async () => {
    const port = await freePort();
    running = startProcess('src/server.ts', testEnv({ PORT: String(port), LOG_LEVEL: 'info' }));
    await running.waitForOutput('API_STARTED');

    const response = await fetch(`http://127.0.0.1:${port}/health`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true, data: { status: 'ok' } });

    running.child.kill('SIGTERM');

    expect(await running.exited).toBe(0);
    await expect(fetch(`http://127.0.0.1:${port}/health`)).rejects.toThrow();
    expect(running.output()).toContain('"event":"SHUTDOWN_STARTED"');
    expect(running.output()).toContain('"event":"SHUTDOWN_COMPLETED"');
  });

  it('exits 0 on SIGINT as well', async () => {
    const port = await freePort();
    running = startProcess('src/server.ts', testEnv({ PORT: String(port), LOG_LEVEL: 'info' }));
    await running.waitForOutput('API_STARTED');

    running.child.kill('SIGINT');

    expect(await running.exited).toBe(0);
  });

  it('is not held open by an idle keep-alive connection', async () => {
    const port = await freePort();
    running = startProcess('src/server.ts', testEnv({ PORT: String(port), LOG_LEVEL: 'info' }));
    await running.waitForOutput('API_STARTED');

    // fetch keeps the connection alive after the response has been read.
    const first = await fetch(`http://127.0.0.1:${port}/health`);
    await first.arrayBuffer();
    running.child.kill('SIGTERM');

    expect(await running.exited).toBe(0);
  });
});

describe('API process startup with bad configuration', () => {
  it('refuses to start, names the variable, and does not print its value', async () => {
    const port = await freePort();
    const running = startProcess(
      'src/server.ts',
      testEnv({ PORT: String(port), SESSION_SECRET: 'much-too-short', WORKER_CONCURRENCY: '0' }),
    );

    expect(await running.exited).toBe(1);

    const output = running.output();
    expect(output).toContain('Invalid environment configuration');
    expect(output).toContain('SESSION_SECRET: must be at least 32 characters');
    expect(output).toContain('WORKER_CONCURRENCY:');
    expect(output).not.toContain('much-too-short');
    expect(output).not.toContain('API_STARTED');
    // The cause is the environment, so there is no stack trace to read through.
    expect(output).not.toMatch(/\n\s+at /);
  });
});

describe('API process startup without its dependencies', () => {
  it('refuses to start when Redis is unreachable, and says so', async () => {
    const port = await freePort();
    const running = startProcess(
      'src/server.ts',
      testEnv({ PORT: String(port), LOG_LEVEL: 'info', REDIS_URL: 'redis://127.0.0.1:1/1' }),
    );

    expect(await running.exited).toBe(1);
    expect(running.output()).toContain('"event":"API_START_FAILED"');
    expect(running.output()).toContain('Could not connect to Redis at 127.0.0.1:1');
    expect(running.output()).not.toContain('API_STARTED');
  });

  it('refuses to start when PostgreSQL is unreachable', async () => {
    const port = await freePort();
    const running = startProcess(
      'src/server.ts',
      testEnv({
        PORT: String(port),
        LOG_LEVEL: 'info',
        DATABASE_URL: 'postgresql://nobody:secret-password@127.0.0.1:1/nowhere',
      }),
    );

    expect(await running.exited).toBe(1);
    expect(running.output()).toContain('"event":"API_START_FAILED"');
    expect(running.output()).not.toContain('secret-password');
    expect(running.output()).not.toContain('API_STARTED');
  });
});
