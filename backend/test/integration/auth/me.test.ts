import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { SESSION_KEY_PREFIX } from '../../../src/http/middleware/session.js';
import { useTestApp } from '../../helpers/app.js';
import { useGoogleStub } from '../../helpers/google.js';
import { dataOf, errorOf } from '../../helpers/http.js';
import { loginWithGoogle, sessionCookieOf, sessionIdOf } from '../../helpers/session.js';

describe('GET /api/auth/me', () => {
  const { google, stub } = useGoogleStub();
  const { app, db, redis } = useTestApp({ overrides: { google } });

  const loggedIn = async () => {
    const agent = request.agent(app);
    const { callback } = await loginWithGoogle(agent, stub());
    return {
      agent,
      sessionId: sessionIdOf(callback) ?? '',
      cookie: sessionCookieOf(callback) ?? '',
    };
  };

  it('returns the signed-in user: id, email, name, and avatar, and nothing else', async () => {
    const { agent } = await loggedIn();
    const user = await db.user.findFirstOrThrow();

    const response = await agent.get('/api/auth/me');

    expect(response.status).toBe(200);
    expect(dataOf(response)).toEqual({
      id: user.id,
      email: 'ada.lovelace@example.com',
      name: 'Ada Lovelace',
      avatarUrl: 'https://lh3.googleusercontent.com/a/stub-avatar',
    });
  });

  it('returns 401 without a session', async () => {
    const response = await request(app).get('/api/auth/me');

    expect(response.status).toBe(401);
    expect(errorOf(response).code).toBe('UNAUTHENTICATED');
  });

  it('returns 401 for a session that began a login but never finished it', async () => {
    const agent = request.agent(app);
    await agent.get('/auth/google');

    expect((await agent.get('/api/auth/me')).status).toBe(401);
  });

  it('returns 401 for a cookie whose signature does not verify', async () => {
    const { cookie } = await loggedIn();
    const value = (cookie.split(';')[0] ?? '').replace(/.$/, (last) => (last === 'A' ? 'B' : 'A'));

    const response = await request(app).get('/api/auth/me').set('Cookie', value);

    expect(response.status).toBe(401);
  });

  it('returns 401 once the session has been removed on the server', async () => {
    const { agent, sessionId } = await loggedIn();
    await redis.del(SESSION_KEY_PREFIX + sessionId);

    expect((await agent.get('/api/auth/me')).status).toBe(401);
  });

  it('returns 401 and ends the session when its user no longer exists', async () => {
    const { agent, sessionId } = await loggedIn();
    await db.user.deleteMany();

    const response = await agent.get('/api/auth/me');

    expect(response.status).toBe(401);
    expect(await redis.exists(SESSION_KEY_PREFIX + sessionId)).toBe(0);
  });

  it('shows changes to the user at once, because the session holds only an ID', async () => {
    const { agent } = await loggedIn();
    await db.user.updateMany({ data: { name: 'Ada King' } });

    expect(dataOf<{ name: string }>(await agent.get('/api/auth/me')).name).toBe('Ada King');
  });

  it('keeps the session alive: each request pushes its expiry out', async () => {
    const { agent, sessionId } = await loggedIn();
    const key = SESSION_KEY_PREFIX + sessionId;
    await redis.pexpire(key, 60_000);

    await agent.get('/api/auth/me').expect(200);

    expect(await redis.pttl(key)).toBeGreaterThan(6 * 24 * 60 * 60 * 1000);
  });
});

describe('access to /api', () => {
  const { google, stub } = useGoogleStub();
  const { app } = useTestApp({ overrides: { google } });

  it.each(['get', 'post', 'patch', 'delete'] as const)(
    'answers 401 to an anonymous %s for a path that does not exist, not 404',
    async (method) => {
      const response = await request(app)[method]('/api/this/route/does/not/exist');

      expect(response.status).toBe(401);
      expect(errorOf(response).code).toBe('UNAUTHENTICATED');
    },
  );

  it('answers 404 for the same path once signed in', async () => {
    const agent = request.agent(app);
    await loginWithGoogle(agent, stub());

    const response = await agent.get('/api/this/route/does/not/exist');

    expect(response.status).toBe(404);
  });
});
