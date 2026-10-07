import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, describe } from 'vitest';
import { createSearchClient } from '../../src/modules/search/client.js';
import { testConfig } from '../helpers/config.js';
import { dockerOutageTestsEnabled } from '../helpers/live.js';
import { waitFor } from '../helpers/queue.js';
import { describeSearchOutage, type Outage } from './search-outage.shared.js';

/**
 * The outage scenario with the Elasticsearch container really stopped and
 * started (`docker compose stop elasticsearch`, then `start`). Off unless
 * asked for:
 *
 *   npm run test:outage -w backend
 */
const run = promisify(execFile);
const repositoryRoot = fileURLToPath(new URL('../../../', import.meta.url));
const compose = (...args: string[]) =>
  run('docker', ['compose', ...args], { cwd: repositoryRoot, timeout: 120_000 });

const config = testConfig().elasticsearch;
const direct = createSearchClient(config, { requestTimeoutMs: 2000 });

const container: Outage = {
  url: config.url,
  cut: async () => {
    await compose('stop', 'elasticsearch');
  },
  restore: async () => {
    await compose('start', 'elasticsearch');
    await waitFor(() => direct.ping().catch(() => false), {
      timeoutMs: 120_000,
      intervalMs: 1000,
      what: 'Elasticsearch to answer again',
    });
  },
};

afterAll(async () => {
  // Whatever happened, Elasticsearch is left running.
  if (dockerOutageTestsEnabled()) await container.restore();
  await direct.close();
});

if (dockerOutageTestsEnabled()) {
  describeSearchOutage('Elasticsearch stopped, then started again (container)', container, {
    // Index jobs back off up to about a minute between tries by the time it is back.
    catchUpMs: 180_000,
    testMs: 400_000,
  });
} else {
  describe.skip('Elasticsearch stopped, then started again (container)', () => {});
}
