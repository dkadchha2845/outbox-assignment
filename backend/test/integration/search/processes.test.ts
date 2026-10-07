import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { concreteIndexName } from '../../../src/modules/search/index-definition.js';
import { testEnv } from '../../helpers/config.js';
import { useTestDatabase } from '../../helpers/db.js';
import { createCampaign, createEmail, sentAt } from '../../helpers/factories.js';
import { dataOf } from '../../helpers/http.js';
import { freePort, loggedEvents, useProcesses } from '../../helpers/process.js';
import { waitFor } from '../../helpers/queue.js';
import { useTestRedis } from '../../helpers/redis.js';
import { useTestSearch } from '../../helpers/search.js';

/**
 * The real entry points as separate processes: the API starting with and
 * without Elasticsearch, and the reindex script run the way an operator runs it.
 */

describe('search and the real processes', () => {
  const db = useTestDatabase();
  useTestRedis();
  const search = useTestSearch({ create: false });
  const processes = useProcesses();

  const startApi = async (env: Record<string, string> = {}) => {
    const port = await freePort();
    const api = processes.start(
      'src/server.ts',
      testEnv({ LOG_LEVEL: 'info', PORT: String(port), ...env }),
    );
    await api.waitForOutput('API_STARTED', 30_000);
    return { api, http: request(`http://127.0.0.1:${port}`) };
  };

  describe('the API at startup', () => {
    it('creates the index and its alias when Elasticsearch has neither', async () => {
      const { api } = await startApi();

      await waitFor(() => loggedEvents(api, 'ELASTICSEARCH_INDEX_CREATED').length === 1, {
        timeoutMs: 15_000,
        what: 'the API to create the index',
      });

      const aliases = await search.client.indices.getAlias({ name: search.alias });
      expect(Object.keys(aliases)).toEqual([concreteIndexName(search.alias)]);
    });

    it('says nothing, and changes nothing, when the index is already there', async () => {
      const first = await startApi();
      await waitFor(() => loggedEvents(first.api, 'ELASTICSEARCH_INDEX_CREATED').length === 1, {
        timeoutMs: 15_000,
        what: 'the first API to create the index',
      });

      const second = await startApi();
      expect((await second.http.get('/ready')).status).toBe(200);

      expect(loggedEvents(second.api, 'ELASTICSEARCH_INDEX_CREATED')).toEqual([]);
      expect(Object.keys(await search.client.indices.get({ index: `${search.alias}*` }))).toEqual([
        concreteIndexName(search.alias),
      ]);
    });

    it('starts, serves, and is ready when Elasticsearch cannot be reached', async () => {
      const { api, http } = await startApi({
        ELASTICSEARCH_URL: `http://127.0.0.1:${await freePort()}`,
      });

      await waitFor(() => loggedEvents(api, 'ELASTICSEARCH_UNAVAILABLE').length === 1, {
        timeoutMs: 15_000,
        what: 'the API to notice that Elasticsearch is away',
      });

      expect(loggedEvents(api, 'ELASTICSEARCH_UNAVAILABLE')[0]).toMatchObject({
        level: 'warn',
        kind: 'unavailable',
      });
      const ready = await http.get('/ready');
      expect(ready.status).toBe(200);
      expect(dataOf(ready)).toMatchObject({ checks: { elasticsearch: 'down' } });
      expect((await http.get('/health')).status).toBe(200);
    });
  });

  describe('npm run search:reindex', () => {
    const seed = async () => {
      const campaign = await createCampaign(db, { subject: 'Confidential pricing' });
      await createEmail(db, { campaignId: campaign.id, sequence: 0, recipient: 'ada@example.com' });
      await createEmail(db, {
        campaignId: campaign.id,
        sequence: 1,
        recipient: 'grace@example.com',
        ...sentAt(new Date()),
      });
    };

    it('rebuilds the index from PostgreSQL and exits 0', async () => {
      await seed();

      const script = processes.start('scripts/reindex.ts', testEnv({ LOG_LEVEL: 'info' }));

      expect(await script.exited).toBe(0);
      expect(loggedEvents(script, 'ELASTICSEARCH_REINDEXED')).toMatchObject([
        { indexed: 2, caughtUp: 0 },
      ]);
      expect(await search.count()).toBe(2);
      expect(await search.client.indices.existsAlias({ name: search.alias })).toBe(true);
    });

    it('exits 1, saying why and nothing about the emails, when Elasticsearch cannot be reached', async () => {
      await seed();

      const script = processes.start(
        'scripts/reindex.ts',
        testEnv({ LOG_LEVEL: 'info', ELASTICSEARCH_URL: `http://127.0.0.1:${await freePort()}` }),
      );

      expect(await script.exited).toBe(1);
      expect(loggedEvents(script, 'ELASTICSEARCH_INDEX_FAILED')).toMatchObject([
        { kind: 'unavailable' },
      ]);
      expect(script.output()).not.toContain('ada@example.com');
      expect(script.output()).not.toContain('Confidential');
    });
  });
});
