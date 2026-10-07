import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { apiRouter } from '../../../src/http/routes/api.js';
import type { UserRepository } from '../../../src/modules/auth/user.repository.js';
import { useTestApp } from '../../helpers/app.js';
import { loginAs, twoUsers } from '../../helpers/auth.js';
import { TEST_LOGIN_SECRET } from '../../helpers/config.js';
import { dataOf, errorOf } from '../../helpers/http.js';
import { sessionCookieOf } from '../../helpers/session.js';

/**
 * Every endpoint in docs/API_SPEC.md under /api. Endpoints that are not built
 * yet are listed too: the guard sits on the router, so they are protected from
 * the moment they are added.
 */
const DOCUMENTED_API_ENDPOINTS: [method: 'get' | 'post' | 'patch', path: string][] = [
  ['get', '/api/auth/me'],
  ['get', '/api/senders'],
  ['post', '/api/senders'],
  ['patch', '/api/senders/0192a1b2-c3d4-7e5f-8a6b-0c1d2e3f4a5b'],
  ['post', '/api/emails/recipients/parse'],
  ['post', '/api/emails/schedule'],
  ['get', '/api/emails/scheduled'],
  ['get', '/api/emails/sent'],
  ['get', '/api/emails/counts'],
  ['get', '/api/emails/0192a1b2-c3d4-7e5f-8a6b-0c1d2e3f4a5b'],
  ['get', '/api/search/emails'],
  ['get', '/api/slack/connect'],
  ['get', '/api/slack/status'],
  ['post', '/api/slack/disconnect'],
  ['post', '/api/slack/test'],
  ['get', '/api/search/emails'],
];

/** The only /api routes meant to work without a session. Adding one is a reviewed decision. */
const PUBLIC_API_ROUTES = ['POST /auth/logout', 'GET /slack/callback'];

describe('authorization', () => {
  const { app } = useTestApp();

  describe('without a session', () => {
    it.each(DOCUMENTED_API_ENDPOINTS)('%s %s answers 401', async (method, path) => {
      const response = await request(app)[method](path);

      expect(response.status).toBe(401);
      expect(errorOf(response).code).toBe('UNAUTHENTICATED');
    });

    it('answers 401 without saying whether the resource exists', async () => {
      const responses = await Promise.all([
        request(app).get('/api/emails/0192a1b2-c3d4-7e5f-8a6b-0c1d2e3f4a5b'),
        request(app).get('/api/no/such/route'),
      ]);

      const bodies = responses.map((response) => response.text.replace(/"requestId":"[^"]+"/, ''));
      expect(new Set(bodies).size).toBe(1);
    });
  });

  describe('the /api router', () => {
    it('has exactly one authentication guard, and only the intended routes above it', () => {
      // Only the order of registration matters here, so every handler is a no-op.
      const anyController = <T extends object>(): T =>
        new Proxy({}, { get: () => () => undefined }) as T;
      const router = apiRouter({
        users: {} as UserRepository,
        authController: anyController(),
        sendersController: anyController(),
        emailsController: anyController(),
        recipientsController: anyController(),
        campaignsController: anyController(),
        searchController: anyController(),
        slackController: anyController(),
        upload: () => undefined,
        scheduleLimiter: () => undefined,
      });

      const layers = router.stack.map((layer) => {
        const route = layer.route as { path: string; methods: Record<string, boolean> } | undefined;
        return route
          ? `${Object.keys(route.methods).join(',').toUpperCase()} ${route.path}`
          : `[${layer.name}]`;
      });
      const guardIndex = layers.indexOf('[requireAuthGuard]');

      expect(layers.filter((layer) => layer === '[requireAuthGuard]')).toHaveLength(1);
      expect(layers.slice(0, guardIndex)).toEqual(PUBLIC_API_ROUTES);
      expect(layers.slice(guardIndex + 1)).toContain('GET /auth/me');
    });
  });

  describe('two signed-in users', () => {
    it('each see their own identity and never the other', async () => {
      const { alice, bob } = await twoUsers(app);

      const [aliceMe, bobMe] = await Promise.all([
        alice.agent.get('/api/auth/me'),
        bob.agent.get('/api/auth/me'),
      ]);

      expect(dataOf(aliceMe)).toMatchObject({ id: alice.user.id, email: 'alice@example.com' });
      expect(dataOf(bobMe)).toMatchObject({ id: bob.user.id, email: 'bob@example.com' });
      expect(alice.user.id).not.toBe(bob.user.id);
    });

    it('are not affected by each other logging out', async () => {
      const { alice, bob } = await twoUsers(app);

      await alice.agent.post('/api/auth/logout').expect(204);

      expect((await alice.agent.get('/api/auth/me')).status).toBe(401);
      expect((await bob.agent.get('/api/auth/me')).status).toBe(200);
    });
  });
});

describe('the test-only login route', () => {
  describe('when its secret is configured (NODE_ENV=test only)', () => {
    const { app, db } = useTestApp();

    it('creates a session for the given email', async () => {
      const { agent, user } = await loginAs(app, { email: 'Tester@Example.com', name: 'Tester' });

      expect(user).toMatchObject({ email: 'tester@example.com', name: 'Tester' });
      expect(dataOf(await agent.get('/api/auth/me'))).toMatchObject({ id: user.id });
      expect(await db.user.count()).toBe(1);
    });

    it('signs the same email in as the same user every time', async () => {
      const first = await loginAs(app, { email: 'same@example.com' });
      const second = await loginAs(app, { email: 'same@example.com' });

      expect(second.user.id).toBe(first.user.id);
    });

    it.each(['', 'wrong-secret', `${TEST_LOGIN_SECRET}x`])(
      'refuses the secret "%s" and creates neither a user nor a session',
      async (secret) => {
        const response = await request(app)
          .post('/auth/test-login')
          .send({ secret, email: 'intruder@example.com' });

        expect([401, 422]).toContain(response.status);
        expect(sessionCookieOf(response)).toBeNull();
        expect(await db.user.count()).toBe(0);
      },
    );

    it('rejects a malformed email', async () => {
      const response = await request(app)
        .post('/auth/test-login')
        .send({ secret: TEST_LOGIN_SECRET, email: 'not-an-email' });

      expect(response.status).toBe(422);
    });
  });

  describe('when its secret is not configured (every real deployment)', () => {
    const { app, db } = useTestApp({
      configure: (config) => ({ ...config, e2eAuthBypassSecret: null }),
    });

    it('does not exist', async () => {
      const response = await request(app)
        .post('/auth/test-login')
        .send({ secret: TEST_LOGIN_SECRET, email: 'intruder@example.com' });

      expect(response.status).toBe(404);
      expect(await db.user.count()).toBe(0);
    });
  });
});
