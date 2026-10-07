import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createDatabase } from '../../../src/db/client.js';
import { createSearchClient } from '../../../src/modules/search/client.js';
import { useTestApp } from '../../helpers/app.js';
import { testConfig } from '../../helpers/config.js';
import { dataOf, errorOf } from '../../helpers/http.js';
import { unreachableRedis } from '../../helpers/redis.js';

describe('GET /ready', () => {
  describe('with PostgreSQL and Redis reachable', () => {
    const { app } = useTestApp();

    it('returns 200 and lists each dependency as up', async () => {
      const response = await request(app).get('/ready');

      expect(response.status).toBe(200);
      expect(dataOf(response)).toEqual({
        status: 'ready',
        checks: { database: 'up', redis: 'up', elasticsearch: 'up' },
      });
    });
  });

  describe('with Elasticsearch unreachable', () => {
    const { app } = useTestApp({
      overrides: {
        searchClient: createSearchClient({
          ...testConfig().elasticsearch,
          // A port nothing listens on.
          url: 'http://127.0.0.1:9',
        }),
      },
    });

    it('is still ready, and says that Elasticsearch is down', async () => {
      const response = await request(app).get('/ready');

      expect(response.status).toBe(200);
      expect(dataOf(response)).toEqual({
        status: 'ready',
        checks: { database: 'up', redis: 'up', elasticsearch: 'down' },
      });
      expect(response.text).not.toMatch(/127\.0\.0\.1|ECONNREFUSED/);
    });
  });

  describe('with Redis unreachable', () => {
    const { app } = useTestApp({ overrides: { redis: unreachableRedis() } });

    it('returns 503, names Redis, and leaks no connection detail', async () => {
      const response = await request(app).get('/ready');

      expect(response.status).toBe(503);
      expect(response.headers['retry-after']).toBe('5');
      expect(errorOf(response)).toMatchObject({
        code: 'SERVICE_UNAVAILABLE',
        details: [{ path: 'redis', message: 'down' }],
      });
      expect(response.text).not.toMatch(/127\.0\.0\.1|ECONNREFUSED|Stream/);
    });

    it('still answers the liveness probe', async () => {
      expect((await request(app).get('/health')).status).toBe(200);
    });
  });

  describe('with PostgreSQL unreachable', () => {
    const unreachableDb = createDatabase({
      url: 'postgresql://nobody:nothing@127.0.0.1:1/nowhere',
    });
    const { app } = useTestApp({ overrides: { db: unreachableDb } });

    it('returns 503 and names the database', async () => {
      const response = await request(app).get('/ready');

      expect(response.status).toBe(503);
      expect(errorOf(response).details).toEqual([{ path: 'database', message: 'down' }]);
      expect(response.text).not.toMatch(/127\.0\.0\.1|nobody|reach/);
    });
  });
});
