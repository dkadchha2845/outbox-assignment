import { connect, createServer, type Server, type Socket } from 'node:net';
import { afterAll, beforeAll, beforeEach } from 'vitest';
import { freePort } from './process.js';

/**
 * A TCP relay in front of a real service, that a test can cut and restore.
 *
 * While it is cut, nothing listens on its port and every connection through it
 * is destroyed: to a client, the service is gone, exactly as when its
 * container is stopped. The service itself keeps running, so other tests are
 * not affected and nothing is left broken if a test fails half way.
 */
export interface TcpProxy {
  /** `http://127.0.0.1:<port>`, to give a client in place of the service's own address. */
  url: string;
  cut: () => Promise<void>;
  restore: () => Promise<void>;
}

export async function startTcpProxy(target: {
  host: string;
  port: number;
}): Promise<TcpProxy & { close: () => Promise<void> }> {
  const port = await freePort();
  const sockets = new Set<Socket>();
  let server: Server | null = null;

  const listen = (): Promise<void> =>
    new Promise((resolve, reject) => {
      const next = createServer((client) => {
        const upstream = connect(target.port, target.host);
        for (const socket of [client, upstream]) {
          sockets.add(socket);
          socket.on('close', () => sockets.delete(socket));
          socket.on('error', () => socket.destroy());
        }
        client.pipe(upstream);
        upstream.pipe(client);
        client.on('close', () => upstream.destroy());
        upstream.on('close', () => client.destroy());
      });
      next.once('error', reject);
      next.listen(port, '127.0.0.1', () => {
        server = next;
        resolve();
      });
    });

  const cut = (): Promise<void> =>
    new Promise((resolve) => {
      const current = server;
      server = null;
      for (const socket of sockets) socket.destroy();
      if (!current) resolve();
      else current.close(() => resolve());
    });

  await listen();

  return {
    url: `http://127.0.0.1:${port}`,
    cut,
    restore: async () => {
      if (!server) await listen();
    },
    close: cut,
  };
}

/** A proxy for a test file: started once, restored before each test, closed at the end. */
export function useTcpProxy(targetUrl: string): () => TcpProxy {
  const target = new URL(targetUrl);
  let proxy: (TcpProxy & { close: () => Promise<void> }) | undefined;

  beforeAll(async () => {
    proxy = await startTcpProxy({ host: target.hostname, port: Number(target.port) });
  });
  beforeEach(async () => {
    await proxy?.restore();
  });
  afterAll(async () => {
    await proxy?.close();
  });

  return () => {
    if (!proxy) throw new Error('The proxy has not started yet.');
    return proxy;
  };
}
