import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../../src/http/app.js';
import { useTestApp } from '../../helpers/app.js';
import { errorOf } from '../../helpers/http.js';
import { unreachableRedis } from '../../helpers/redis.js';

/** Small limits so a test reaches them in a handful of requests. */
const tightLimits = { windowMs: 60_000, general: 5, auth: 2, schedule: 1 };

describe('request rate limiting', () => {
  const ctx = useTestApp({
    configure: (config) => ({ ...config, apiRateLimit: tightLimits }),
  });

  const hit = (path = '/api/anything') => request(ctx.app).get(path);

  it('allows requests up to the limit and refuses the next one with 429', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 6; i += 1) statuses.push((await hit()).status);

    expect(statuses).toEqual([404, 404, 404, 404, 404, 429]);
  });

  it('answers 429 in the error envelope with a Retry-After header', async () => {
    for (let i = 0; i < 5; i += 1) await hit();

    const response = await hit();

    expect(response.status).toBe(429);
    expect(errorOf(response).code).toBe('RATE_LIMITED');
    const retryAfter = Number(response.headers['retry-after']);
    expect(retryAfter).toBeGreaterThan(0);
    expect(retryAfter).toBeLessThanOrEqual(60);
    expect(ctx.unexpectedErrors).toEqual([]);
  });

  it('tells the client its remaining budget on every response', async () => {
    const response = await hit();

    expect(response.headers['ratelimit-policy']).toMatch(/q=5/);
    expect(response.headers['ratelimit']).toMatch(/r=4/);
  });

  it('keeps its counters in Redis, with an expiry', async () => {
    await hit();
    await hit();

    const keys = await ctx.redis.keys('http-rl:general:*');
    expect(keys).toHaveLength(1);
    const key = keys[0] ?? '';
    expect(await ctx.redis.get(key)).toBe('2');
    const ttl = await ctx.redis.pttl(key);
    expect(ttl).toBeGreaterThan(0);
    expect(ttl).toBeLessThanOrEqual(60_000);
  });

  it('shares one budget between API instances', async () => {
    const second = createApp({
      config: ctx.config,
      db: ctx.db,
      redis: ctx.redis,
      reportUnexpectedError: () => {},
      reportInfrastructureError: () => {},
    });

    const statuses: number[] = [];
    for (let i = 0; i < 6; i += 1) {
      const instance = i % 2 === 0 ? ctx.app : second;
      statuses.push((await request(instance).get('/api/anything')).status);
    }

    // Three requests each: neither instance alone reached five, together they did.
    expect(statuses).toEqual([404, 404, 404, 404, 404, 429]);
  });

  it('counts concurrent requests exactly, without losing or doubling any', async () => {
    const responses = await Promise.all(Array.from({ length: 20 }, () => hit()));

    const allowed = responses.filter((response) => response.status !== 429);
    expect(allowed).toHaveLength(5);
    expect(await ctx.redis.get((await ctx.redis.keys('http-rl:general:*'))[0] ?? '')).toBe('20');
  });

  it('starts a fresh budget when the window expires', async () => {
    for (let i = 0; i < 6; i += 1) await hit();
    expect((await hit()).status).toBe(429);

    // Expire the window instead of waiting a minute for it.
    const [key] = await ctx.redis.keys('http-rl:general:*');
    await ctx.redis.pexpire(key ?? '', 1);
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect((await hit()).status).toBe(404);
  });

  it('applies a stricter limit to the auth routes', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 3; i += 1) statuses.push((await hit('/auth/google')).status);

    expect(statuses).toEqual([404, 404, 429]);
  });

  it('never limits the health probes', async () => {
    for (let i = 0; i < 10; i += 1) {
      expect((await request(ctx.app).get('/health')).status).toBe(200);
    }
    expect(await ctx.redis.keys('http-rl:*')).toEqual([]);
  });
});

describe('request rate limiting when Redis is down', () => {
  const infrastructureErrors: unknown[] = [];
  const ctx = useTestApp({
    configure: (config) => ({ ...config, apiRateLimit: tightLimits }),
    overrides: {
      redis: unreachableRedis(),
      reportInfrastructureError: (error) => infrastructureErrors.push(error),
    },
  });

  it('lets requests through instead of failing or hanging, and reports the outage', async () => {
    const started = Date.now();
    const statuses: number[] = [];
    for (let i = 0; i < 8; i += 1) {
      statuses.push((await request(ctx.app).get('/api/anything')).status);
    }

    expect(statuses).toEqual(Array(8).fill(404));
    expect(infrastructureErrors.length).toBeGreaterThan(0);
    expect(ctx.unexpectedErrors).toEqual([]);
    // Eight requests against a dead Redis must not each wait for a timeout.
    expect(Date.now() - started).toBeLessThan(4000);
  });
});
