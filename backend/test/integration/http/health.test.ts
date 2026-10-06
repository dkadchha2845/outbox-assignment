import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../../src/http/app.js';
import { testConfig } from '../../helpers/config.js';

describe('GET /health', () => {
  const app = createApp({ config: testConfig() });

  it('returns 200 in the success envelope', async () => {
    const response = await request(app).get('/health');

    expect(response.status).toBe(200);
    expect(response.headers['content-type']).toMatch(/application\/json/);
    expect(response.body).toMatchObject({ success: true, data: { status: 'ok' } });
  });

  it('does not advertise the framework', async () => {
    const response = await request(app).get('/health');

    expect(response.headers['x-powered-by']).toBeUndefined();
  });
});

describe('unknown routes', () => {
  const app = createApp({ config: testConfig() });

  it('return 404 in the error envelope, as JSON', async () => {
    const response = await request(app).get('/api/does-not-exist');

    expect(response.status).toBe(404);
    expect(response.headers['content-type']).toMatch(/application\/json/);
    expect(response.body).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
  });

  it('do the same for other methods', async () => {
    const response = await request(app).post('/api/does-not-exist').send({ any: 'thing' });

    expect(response.status).toBe(404);
    expect(response.body).toMatchObject({ success: false, error: { code: 'NOT_FOUND' } });
  });
});
