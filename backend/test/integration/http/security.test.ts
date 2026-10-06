import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { useTestApp } from '../../helpers/app.js';
import { errorOf } from '../../helpers/http.js';

const DASHBOARD = 'http://localhost:5173';
const ELSEWHERE = 'https://evil.example.com';

describe('security headers', () => {
  const { app } = useTestApp();

  it.each(['/health', '/any/does-not-exist'])('are set on %s, errors included', async (path) => {
    const { headers } = await request(app).get(path);

    expect(headers['x-content-type-options']).toBe('nosniff');
    expect(headers['x-frame-options']).toBe('SAMEORIGIN');
    expect(headers['strict-transport-security']).toMatch(/max-age=\d+/);
    expect(headers['content-security-policy']).toContain("default-src 'self'");
    expect(headers['referrer-policy']).toBe('no-referrer');
    expect(headers['x-powered-by']).toBeUndefined();
  });

  it('tell browsers and caches not to store API responses', async () => {
    const { headers } = await request(app).get('/any/anything');

    expect(headers['cache-control']).toBe('no-store');
  });
});

describe('CORS', () => {
  const { app } = useTestApp();

  it('answers a preflight from the dashboard with credentials allowed', async () => {
    const response = await request(app)
      .options('/api/emails/schedule')
      .set('Origin', DASHBOARD)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', 'content-type,idempotency-key');

    expect(response.status).toBe(204);
    expect(response.headers['access-control-allow-origin']).toBe(DASHBOARD);
    expect(response.headers['access-control-allow-credentials']).toBe('true');
    expect(response.headers['access-control-allow-methods']).toBe('GET,POST,PATCH,DELETE');
    expect(response.headers['access-control-allow-headers']).toBe('Content-Type,Idempotency-Key');
  });

  it('never names another origin, so a browser there cannot read the response', async () => {
    const preflight = await request(app)
      .options('/api/emails/schedule')
      .set('Origin', ELSEWHERE)
      .set('Access-Control-Request-Method', 'POST');
    const simple = await request(app).get('/any/anything').set('Origin', ELSEWHERE);

    for (const response of [preflight, simple]) {
      expect(response.headers['access-control-allow-origin']).toBe(DASHBOARD);
      expect(response.headers['access-control-allow-origin']).not.toBe('*');
    }
  });

  it('lets the dashboard read the request ID and rate-limit headers', async () => {
    const response = await request(app).get('/any/anything').set('Origin', DASHBOARD);

    expect(response.headers['access-control-expose-headers']).toContain('X-Request-Id');
    expect(response.headers['access-control-expose-headers']).toContain('Retry-After');
  });
});

describe('origin check on writes', () => {
  const { app, logs } = useTestApp();

  it.each(['post', 'patch', 'delete'] as const)(
    'refuses a %s whose Origin is another site',
    async (method) => {
      const response = await request(app)[method]('/any/senders').set('Origin', ELSEWHERE);

      expect(response.status).toBe(403);
      expect(errorOf(response).code).toBe('ORIGIN_NOT_ALLOWED');
      expect(logs.byEvent('UNEXPECTED_ERROR')).toEqual([]);
    },
  );

  it.each([
    ['an opaque origin', 'null'],
    ['the dashboard host on another port', 'http://localhost:9999'],
    ['the dashboard host over another scheme', 'https://localhost:5173'],
    ['a look-alike domain', 'http://localhost:5173.evil.example.com'],
  ])('refuses %s', async (_label, origin) => {
    const response = await request(app).post('/any/senders').set('Origin', origin);

    expect(response.status).toBe(403);
  });

  it('refuses a cross-site write even when the browser sent no Origin', async () => {
    const response = await request(app).post('/any/senders').set('Sec-Fetch-Site', 'cross-site');

    expect(response.status).toBe(403);
  });

  it('refuses before the body is parsed', async () => {
    const response = await request(app)
      .post('/any/senders')
      .set('Origin', ELSEWHERE)
      .set('Content-Type', 'application/json')
      .send('{this is not json');

    // A 400 here would mean the body was read before the origin was checked.
    expect(response.status).toBe(403);
  });

  it('lets a write from the dashboard through', async () => {
    const response = await request(app).post('/any/senders').set('Origin', DASHBOARD);

    // 404 because the route does not exist yet; the point is that it is not 403.
    expect(response.status).toBe(404);
  });

  it('lets a write with no Origin through: it is not from a browser page', async () => {
    const response = await request(app).post('/any/senders');

    expect(response.status).toBe(404);
  });

  it('does not apply to reads', async () => {
    const response = await request(app).get('/any/senders').set('Origin', ELSEWHERE);

    expect(response.status).toBe(404);
  });
});
