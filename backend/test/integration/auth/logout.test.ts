import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { SESSION_KEY_PREFIX } from '../../../src/http/middleware/session.js';
import { useTestApp } from '../../helpers/app.js';
import { useGoogleStub } from '../../helpers/google.js';
import { loginWithGoogle, sessionCookieOf, sessionIdOf } from '../../helpers/session.js';

describe('POST /api/auth/logout', () => {
  const { google, stub } = useGoogleStub();
  const { app, db, redis, logs } = useTestApp({ overrides: { google } });

  const loggedIn = async (claims = {}) => {
    const agent = request.agent(app);
    const { callback } = await loginWithGoogle(agent, stub(), claims);
    return {
      agent,
      sessionId: sessionIdOf(callback) ?? '',
      /** `name=value`, as a client that copied the cookie would send it. */
      cookie: (sessionCookieOf(callback) ?? '').split(';')[0] ?? '',
    };
  };

  it('returns 204 and deletes the session on the server', async () => {
    const { agent, sessionId } = await loggedIn();
    expect(await redis.exists(SESSION_KEY_PREFIX + sessionId)).toBe(1);

    const response = await agent.post('/api/auth/logout');

    expect(response.status).toBe(204);
    expect(response.text).toBe('');
    expect(await redis.exists(SESSION_KEY_PREFIX + sessionId)).toBe(0);
    expect(await redis.keys(`${SESSION_KEY_PREFIX}*`)).toEqual([]);
  });

  it('tells the browser to drop the cookie', async () => {
    const { agent } = await loggedIn();

    const response = await agent.post('/api/auth/logout');

    const cookie = sessionCookieOf(response) ?? '';
    expect(cookie).toMatch(/^rib\.sid=;/);
    expect(cookie).toMatch(/Expires=Thu, 01 Jan 1970/);
    expect(cookie).toMatch(/; HttpOnly/);
    expect(cookie).toMatch(/; SameSite=Lax/);
  });

  it('makes a copy of the old cookie useless', async () => {
    const { agent, cookie } = await loggedIn();
    await request(app).get('/api/auth/me').set('Cookie', cookie).expect(200);

    await agent.post('/api/auth/logout').expect(204);

    // Someone who copied the cookie before logout replays it afterwards.
    const replay = await request(app).get('/api/auth/me').set('Cookie', cookie);
    expect(replay.status).toBe(401);
  });

  it('logs the user out in the browser that asked', async () => {
    const { agent } = await loggedIn();

    await agent.post('/api/auth/logout');

    expect((await agent.get('/api/auth/me')).status).toBe(401);
  });

  it('writes an audit entry and a log line', async () => {
    const { agent } = await loggedIn();
    const user = await db.user.findFirstOrThrow();

    await agent.post('/api/auth/logout');

    const audit = await db.auditLog.findMany({ where: { action: 'LOGOUT' } });
    expect(audit).toMatchObject([{ userId: user.id, entityType: 'user', entityId: user.id }]);
    expect(logs.byEvent('LOGOUT')).toMatchObject([{ userId: user.id }]);
  });

  it('ends only that session: the same user stays logged in on another device', async () => {
    const laptop = await loggedIn();
    const phone = await loggedIn();

    await laptop.agent.post('/api/auth/logout');

    expect((await laptop.agent.get('/api/auth/me')).status).toBe(401);
    expect((await phone.agent.get('/api/auth/me')).status).toBe(200);
  });

  it('is a harmless no-op without a session', async () => {
    const response = await request(app).post('/api/auth/logout');

    expect(response.status).toBe(204);
    expect(await db.auditLog.count({ where: { action: 'LOGOUT' } })).toBe(0);
    expect(logs.byEvent('LOGOUT')).toEqual([]);
  });

  it('can be called twice', async () => {
    const { agent } = await loggedIn();

    await agent.post('/api/auth/logout').expect(204);
    await agent.post('/api/auth/logout').expect(204);

    expect(await db.auditLog.count({ where: { action: 'LOGOUT' } })).toBe(1);
  });

  it('cannot be triggered from another site', async () => {
    const { agent } = await loggedIn();

    const forged = await agent.post('/api/auth/logout').set('Origin', 'https://evil.example.com');

    expect(forged.status).toBe(403);
    expect((await agent.get('/api/auth/me')).status).toBe(200);
  });

  it('does not happen on GET, so a link or an image tag cannot log a user out', async () => {
    const { agent } = await loggedIn();

    const response = await agent.get('/api/auth/logout');

    expect(response.status).toBe(404);
    expect((await agent.get('/api/auth/me')).status).toBe(200);
  });

  it('still logs the user out if the audit record cannot be written', async () => {
    const { agent, sessionId } = await loggedIn();
    // With the user row gone, the audit insert fails on its foreign key.
    await db.user.deleteMany();

    const response = await agent.post('/api/auth/logout');

    expect(response.status).toBe(204);
    expect(await redis.exists(SESSION_KEY_PREFIX + sessionId)).toBe(0);
    expect(logs.byEvent('UNEXPECTED_ERROR')).toHaveLength(1);
    expect(await db.auditLog.count({ where: { action: 'LOGOUT' } })).toBe(0);
  });
});
