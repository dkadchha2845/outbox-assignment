import { afterAll } from 'vitest';
import { testConfig } from '../helpers/config.js';
import { startTcpProxy } from '../helpers/tcp-proxy.js';
import { describeSearchOutage } from './search-outage.shared.js';

/**
 * The outage scenario with the network to Elasticsearch cut: a TCP relay in
 * front of the real Elasticsearch stops listening and drops its connections,
 * and later listens again. To the application that is what a stopped
 * container looks like. Elasticsearch itself keeps running, so this is safe
 * to run with every other test. The version that stops the container is
 * search-outage.docker.test.ts.
 */
const target = new URL(testConfig().elasticsearch.url);
const proxy = await startTcpProxy({ host: target.hostname, port: Number(target.port) });

afterAll(async () => {
  await proxy.close();
});

describeSearchOutage('Elasticsearch unreachable, then reachable again (network cut)', proxy, {
  catchUpMs: 30_000,
  testMs: 90_000,
});
