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
    running = startProcess('src/server.ts', testEnv({ PORT: String(port) }));
    await running.waitForOutput('listening');

    const response = await fetch(`http://127.0.0.1:${port}/health`);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ success: true, data: { status: 'ok' } });

    running.child.kill('SIGTERM');

    expect(await running.exited).toBe(0);
    await expect(fetch(`http://127.0.0.1:${port}/health`)).rejects.toThrow();
  });

  it('exits 0 on SIGINT as well', async () => {
    const port = await freePort();
    running = startProcess('src/server.ts', testEnv({ PORT: String(port) }));
    await running.waitForOutput('listening');

    running.child.kill('SIGINT');

    expect(await running.exited).toBe(0);
  });

  it('is not held open by an idle keep-alive connection', async () => {
    const port = await freePort();
    running = startProcess('src/server.ts', testEnv({ PORT: String(port) }));
    await running.waitForOutput('listening');

    // fetch keeps the connection alive after the response has been read.
    const first = await fetch(`http://127.0.0.1:${port}/health`);
    await first.arrayBuffer();
    running.child.kill('SIGTERM');

    expect(await running.exited).toBe(0);
  });
});
