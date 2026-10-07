import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { createApp } from '../../../src/http/app.js';
import { useTestApp } from '../../helpers/app.js';
import { loginAs } from '../../helpers/auth.js';
import { errorOf } from '../../helpers/http.js';
import { unreachableRedis } from '../../helpers/redis.js';
import { noSearchIndexJobs } from '../../../src/queues/search-index.js';

/** Small limits so a test reaches them in a handful of requests. */
const tightLimits = { windowMs: 60_000, general: 5, auth: 2, schedule: 1 };

describe('request rate limiting', () => {
  const ctx = useTestApp({
    configure: (config) => ({ ...config, apiRateLimit: tightLimits }),
  });

  const hit = (path = '/any/anything') => request(ctx.app).get(path);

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
    expect(ctx.logs.byEvent('UNEXPECTED_ERROR')).toEqual([]);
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
      logger: ctx.logs.logger,
      emailEnqueuer: { enqueuePending: () => Promise.resolve(0) },
      searchIndexJobs: noSearchIndexJobs,
      queues: ctx.queues,
    });

    const statuses: number[] = [];
    for (let i = 0; i < 6; i += 1) {
      const instance = i % 2 === 0 ? ctx.app : second;
      statuses.push((await request(instance).get('/any/anything')).status);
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
    for (let i = 0; i < 3; i += 1) statuses.push((await hit('/auth/unknown')).status);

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
  const ctx = useTestApp({
    configure: (config) => ({ ...config, apiRateLimit: tightLimits }),
    overrides: { redis: unreachableRedis() },
  });

  it('lets requests through instead of failing or hanging, and reports the outage', async () => {
    const started = Date.now();
    const statuses: number[] = [];
    for (let i = 0; i < 8; i += 1) {
      statuses.push((await request(ctx.app).get('/any/anything')).status);
    }

    expect(statuses).toEqual(Array(8).fill(404));
    expect(ctx.logs.byEvent('RATE_LIMIT_STORE_ERROR').length).toBeGreaterThan(0);
    expect(ctx.logs.byEvent('RATE_LIMIT_STORE_ERROR')[0]?.level).toBe('warn');
    expect(ctx.logs.byEvent('UNEXPECTED_ERROR')).toEqual([]);
    // Eight requests against a dead Redis must not each wait for a timeout.
    expect(Date.now() - started).toBeLessThan(4000);
  });
});

describe('request rate limiting by user', () => {
  const ctx = useTestApp({
    configure: (config) => ({ ...config, apiRateLimit: tightLimits }),
  });

  it('gives each signed-in user their own budget, even from the same address', async () => {
    const alice = await loginAs(ctx.app, { email: 'alice@example.com' });
    const bob = await loginAs(ctx.app, { email: 'bob@example.com' });

    const aliceStatuses: number[] = [];
    for (let i = 0; i < 6; i += 1) {
      aliceStatuses.push((await alice.agent.get('/api/auth/me')).status);
    }

    expect(aliceStatuses).toEqual([200, 200, 200, 200, 200, 429]);
    // Alice is out of budget; Bob, on the same address, is not.
    expect((await bob.agent.get('/api/auth/me')).status).toBe(200);
  });

  it('counts a signed-in user by ID and an anonymous client by address', async () => {
    const { agent, user } = await loginAs(ctx.app);
    await agent.get('/api/auth/me');
    await request(ctx.app).get('/any/thing');

    const keys = await ctx.redis.keys('http-rl:general:*');

    expect(keys).toContain(`http-rl:general:user:${user.id}`);
    expect(keys.some((key) => key.startsWith('http-rl:general:ip:'))).toBe(true);
  });

  it('keeps counting login attempts by address, whoever is signed in', async () => {
    const { agent } = await loginAs(ctx.app);

    const statuses: number[] = [];
    for (let i = 0; i < 3; i += 1) statuses.push((await agent.get('/auth/unknown')).status);

    // The login itself was the first of two allowed hits on /auth from this address.
    expect(statuses).toEqual([404, 429, 429]);
  });
});
