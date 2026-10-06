import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { SESSION_KEY_PREFIX } from '../../../src/http/middleware/session.js';
import { useTestApp } from '../../helpers/app.js';
import { useGoogleStub } from '../../helpers/google.js';
import { STUB_CLIENT } from '../../helpers/google-stub.js';
import { errorOf } from '../../helpers/http.js';
import { unreachableRedis } from '../../helpers/redis.js';
import {
  loginWithGoogle,
  sessionCookieOf,
  sessionIdOf,
  storedSession,
} from '../../helpers/session.js';

const DASHBOARD = 'http://localhost:5173';
const JWT = /eyJ[A-Za-z0-9_-]{10,}\./;

describe('Google login', () => {
  const { google, stub } = useGoogleStub();
  const { app, db, redis, logs } = useTestApp({ overrides: { google } });

  /** Starts a login in a fresh browser and returns what is needed to finish it. */
  const begin = async () => {
    const agent = request.agent(app);
    const response = await agent.get('/auth/google');
    const url = response.headers.location ?? '';
    return { agent, response, url, state: new URL(url).searchParams.get('state') ?? '' };
  };

  describe('GET /auth/google', () => {
    it('redirects to Google with the client ID, redirect URI, state, nonce, and PKCE challenge', async () => {
      const { response, url } = await begin();
      const params = new URL(url).searchParams;

      expect(response.status).toBe(302);
      expect(url).toMatch(/^https:\/\/accounts\.google\.com\/o\/oauth2\/v2\/auth\?/);
      expect(params.get('client_id')).toBe(STUB_CLIENT.clientId);
      expect(params.get('redirect_uri')).toBe(STUB_CLIENT.callbackUrl);
      expect(params.get('scope')).toBe('openid email profile');
      expect(params.get('code_challenge_method')).toBe('S256');
      for (const name of ['state', 'nonce', 'code_challenge']) {
        expect(params.get(name)?.length).toBeGreaterThanOrEqual(43);
      }
    });

    it('keeps the state, nonce, and PKCE verifier on the server, in the session', async () => {
      const { response, url, state } = await begin();
      const params = new URL(url).searchParams;

      const session = await storedSession(redis, sessionIdOf(response) ?? '');

      expect(session?.pendingLogin).toMatchObject({ state, nonce: params.get('nonce') });
      expect(session?.userId).toBeUndefined();
      const verifier = (session?.pendingLogin as { codeVerifier: string }).codeVerifier;
      expect(url).not.toContain(verifier);
      expect(sessionCookieOf(response)).not.toContain(verifier);
    });

    it('sets a session cookie that scripts cannot read and other sites cannot send on writes', async () => {
      const { response } = await begin();
      const cookie = sessionCookieOf(response) ?? '';

      expect(cookie).toMatch(/; Path=\//);
      expect(cookie).toMatch(/; HttpOnly/);
      expect(cookie).toMatch(/; SameSite=Lax/);
      expect(cookie).toMatch(/; Expires=/);
    });
  });

  describe('session lifetime', () => {
    const TEN_MINUTES = 10 * 60 * 1000;
    const SEVEN_DAYS = 7 * 24 * 60 * 60 * 1000;

    it('keeps a session that only started a login for ten minutes, not seven days', async () => {
      const { response } = await begin();

      const ttl = await redis.pttl(SESSION_KEY_PREFIX + (sessionIdOf(response) ?? ''));

      expect(ttl).toBeGreaterThan(TEN_MINUTES - 5000);
      expect(ttl).toBeLessThanOrEqual(TEN_MINUTES);
    });

    it('gives the session the full lifetime once the login completes', async () => {
      const agent = request.agent(app);
      const { callback } = await loginWithGoogle(agent, stub());

      const ttl = await redis.pttl(SESSION_KEY_PREFIX + (sessionIdOf(callback) ?? ''));

      expect(ttl).toBeGreaterThan(SEVEN_DAYS - 5000);
      expect(ttl).toBeLessThanOrEqual(SEVEN_DAYS);
    });

    it('does not shorten the session of a signed-in user who starts the login again', async () => {
      const agent = request.agent(app);
      const { callback } = await loginWithGoogle(agent, stub());
      const key = SESSION_KEY_PREFIX + (sessionIdOf(callback) ?? '');

      await agent.get('/auth/google');

      expect(await redis.pttl(key)).toBeGreaterThan(SEVEN_DAYS - 5000);
      expect((await agent.get('/api/auth/me')).status).toBe(200);
    });
  });

  describe('a successful login', () => {
    it('creates the user, starts a session, and sends the browser to the dashboard', async () => {
      const agent = request.agent(app);

      const { callback } = await loginWithGoogle(agent, stub());

      expect(callback.status).toBe(302);
      expect(callback.headers.location).toBe(`${DASHBOARD}/`);

      const user = await db.user.findUniqueOrThrow({
        where: { email: 'ada.lovelace@example.com' },
      });
      expect(user.name).toBe('Ada Lovelace');
      const session = await storedSession(redis, sessionIdOf(callback) ?? '');
      expect(session?.userId).toBe(user.id);
      expect(session?.pendingLogin).toBeUndefined();

      expect(logs.byEvent('LOGIN_SUCCEEDED')).toMatchObject([
        { level: 'info', userId: user.id, outcome: 'created' },
      ]);
    });

    it('gives the logged-in session a new ID and deletes the one from before login', async () => {
      const agent = request.agent(app);

      const { begin: beginResponse, callback } = await loginWithGoogle(agent, stub());

      const before = sessionIdOf(beginResponse) ?? '';
      const after = sessionIdOf(callback) ?? '';
      expect(before).not.toBe('');
      expect(after).not.toBe('');
      expect(after).not.toBe(before);
      expect(await storedSession(redis, before)).toBeNull();
      expect(await redis.keys(`${SESSION_KEY_PREFIX}*`)).toEqual([`${SESSION_KEY_PREFIX}${after}`]);
    });

    it('stores only the user ID in the session: no profile, no token', async () => {
      const agent = request.agent(app);
      const { callback } = await loginWithGoogle(agent, stub());

      const raw = (await redis.get(SESSION_KEY_PREFIX + (sessionIdOf(callback) ?? ''))) ?? '';

      expect(Object.keys(JSON.parse(raw) as object).sort()).toEqual(['cookie', 'userId']);
      expect(raw).not.toMatch(JWT);
      expect(raw).not.toContain('ada.lovelace@example.com');
    });

    it('recognizes the same Google account on a second login', async () => {
      await loginWithGoogle(request.agent(app), stub());
      await loginWithGoogle(request.agent(app), stub());

      expect(await db.user.count()).toBe(1);
      expect(logs.byEvent('LOGIN_SUCCEEDED').map((line) => line.outcome)).toEqual([
        'created',
        'returning',
      ]);
    });

    it('writes no token, code, or state to the log', async () => {
      const { agent, url, state } = await begin();
      const code = stub().approve(url);
      await agent.get('/auth/google/callback').query({ code, state });

      expect(logs.raw()).not.toMatch(JWT);
      expect(logs.raw()).not.toContain(code);
      expect(logs.raw()).not.toContain(state);
      expect(logs.raw()).not.toContain(STUB_CLIENT.clientSecret);
    });
  });

  describe('refuses', () => {
    /** Asserts a refusal: back to the login page with a code, and nobody logged in. */
    const expectRefused = async (
      response: request.Response,
      error: string,
      options: { tokenEndpointCalled?: boolean } = {},
    ) => {
      expect(response.status).toBe(302);
      expect(response.headers.location).toBe(`${DASHBOARD}/login?error=${error}`);
      expect(await db.user.count()).toBe(0);
      const sessions = await Promise.all(
        (await redis.keys(`${SESSION_KEY_PREFIX}*`)).map((key) => redis.get(key)),
      );
      expect(sessions.every((raw) => !(raw ?? '').includes('userId'))).toBe(true);
      if (options.tokenEndpointCalled === false) expect(stub().tokenRequests).toEqual([]);
      expect(logs.byEvent('LOGIN_REFUSED')).toHaveLength(1);
      expect(logs.byEvent('LOGIN_SUCCEEDED')).toEqual([]);
    };

    it('a callback whose state is not the one this browser was given', async () => {
      const { agent, url } = await begin();
      const code = stub().approve(url);

      const response = await agent.get('/auth/google/callback').query({ code, state: 'forged' });

      await expectRefused(response, 'oauth_state_mismatch', { tokenEndpointCalled: false });
    });

    it('a callback with no state', async () => {
      const { agent, url } = await begin();

      const response = await agent
        .get('/auth/google/callback')
        .query({ code: stub().approve(url) });

      await expectRefused(response, 'oauth_state_mismatch', { tokenEndpointCalled: false });
    });

    it('a callback in a browser that never started a login', async () => {
      const { url, state } = await begin();
      const code = stub().approve(url);

      // A different browser: no session cookie from the login that was started.
      const response = await request(app).get('/auth/google/callback').query({ code, state });

      await expectRefused(response, 'oauth_state_mismatch', { tokenEndpointCalled: false });
    });

    it("an attacker's valid code and state delivered to a victim's browser (login CSRF)", async () => {
      const attacker = await begin();
      const attackerCode = stub().approve(attacker.url);
      const victim = await begin();

      const response = await victim.agent
        .get('/auth/google/callback')
        .query({ code: attackerCode, state: attacker.state });

      await expectRefused(response, 'oauth_state_mismatch', { tokenEndpointCalled: false });
    });

    it('the same callback a second time, even in the browser that just logged in', async () => {
      const { agent, url, state } = await begin();
      const code = stub().approve(url);
      await agent.get('/auth/google/callback').query({ code, state }).expect(302);

      const replay = await agent.get('/auth/google/callback').query({ code, state });

      expect(replay.headers.location).toBe(`${DASHBOARD}/login?error=oauth_state_mismatch`);
      // The code was offered to Google once, by the first callback only.
      expect(stub().tokenRequests).toHaveLength(1);
      expect(logs.byEvent('LOGIN_SUCCEEDED')).toHaveLength(1);
      expect(logs.byEvent('LOGIN_REFUSED')).toHaveLength(1);
    });

    it('a failed attempt cannot be retried with the same state', async () => {
      const { agent, url, state } = await begin();
      await agent.get('/auth/google/callback').query({ code: 'wrong-code', state });
      logs.clear();

      const retry = await agent
        .get('/auth/google/callback')
        .query({ code: stub().approve(url), state });

      await expectRefused(retry, 'oauth_state_mismatch');
    });

    it('a login left unfinished for more than ten minutes', async () => {
      const { agent, response, url, state } = await begin();
      const key = SESSION_KEY_PREFIX + (sessionIdOf(response) ?? '');
      const session = JSON.parse((await redis.get(key)) ?? '{}') as {
        pendingLogin: { startedAt: number };
      };
      session.pendingLogin.startedAt -= 11 * 60 * 1000;
      await redis.set(key, JSON.stringify(session), 'KEEPTTL');

      const callback = await agent
        .get('/auth/google/callback')
        .query({ code: stub().approve(url), state });

      await expectRefused(callback, 'login_expired', { tokenEndpointCalled: false });
    });

    it('when the user declines on the Google consent screen', async () => {
      const { agent, state } = await begin();

      const response = await agent
        .get('/auth/google/callback')
        .query({ error: 'access_denied', state });

      await expectRefused(response, 'access_denied', { tokenEndpointCalled: false });
    });

    it('a callback with the right state but no code', async () => {
      const { agent, state } = await begin();

      const response = await agent.get('/auth/google/callback').query({ state });

      await expectRefused(response, 'oauth_failed', { tokenEndpointCalled: false });
    });

    it('a code Google rejects', async () => {
      const { agent, state } = await begin();

      const response = await agent.get('/auth/google/callback').query({ code: 'made-up', state });

      await expectRefused(response, 'oauth_failed');
    });

    it('an account whose email is not verified', async () => {
      const { agent, url, state } = await begin();
      const code = stub().approve(url, { email_verified: false });

      const response = await agent.get('/auth/google/callback').query({ code, state });

      await expectRefused(response, 'email_not_verified');
    });

    it('an ID token with a forged signature', async () => {
      const { agent, url, state } = await begin();
      const code = stub().approveWithForgedSignature(url);

      const response = await agent.get('/auth/google/callback').query({ code, state });

      await expectRefused(response, 'oauth_failed');
      expect(logs.byEvent('LOGIN_REFUSED')[0]).toMatchObject({ detail: 'id_token_invalid' });
    });

    it('never reflects anything from the query string into the redirect', async () => {
      const { agent, state } = await begin();

      const response = await agent
        .get('/auth/google/callback')
        .query({ error: 'https://evil.example.com/?x=<script>', state });

      expect(response.headers.location).toBe(`${DASHBOARD}/login?error=oauth_failed`);
    });
  });

  it('refuses a second Google account for an email that already has one', async () => {
    await loginWithGoogle(request.agent(app), stub());
    logs.clear();

    const { callback } = await loginWithGoogle(request.agent(app), stub(), {
      sub: 'another-google-id',
    });

    expect(callback.headers.location).toBe(`${DASHBOARD}/login?error=account_conflict`);
    expect(await db.oAuthAccount.count()).toBe(1);
    expect(logs.byEvent('LOGIN_SUCCEEDED')).toEqual([]);
  });
});

describe('Google login when it is not configured', () => {
  const { app, logs } = useTestApp({ overrides: { google: null } });

  it('sends the browser back to the login page with a clear code, and does not crash', async () => {
    const response = await request(app).get('/auth/google');

    expect(response.status).toBe(302);
    expect(response.headers.location).toBe(`${DASHBOARD}/login?error=not_configured`);
    expect(logs.byEvent('LOGIN_REFUSED')).toMatchObject([{ refusal: 'not_configured' }]);
  });
});

describe('the session cookie over HTTPS', () => {
  const { google } = useGoogleStub();
  const { app } = useTestApp({
    overrides: { google },
    configure: (config) => ({
      ...config,
      http: { ...config.http, frontendOrigin: 'https://app.example.com', trustProxy: 1 },
      session: { ...config.session, cookieSecure: true },
    }),
  });

  it('is marked Secure', async () => {
    const response = await request(app).get('/auth/google').set('X-Forwarded-Proto', 'https');

    expect(sessionCookieOf(response)).toMatch(/; Secure/);
  });

  it('is not sent at all over plain HTTP', async () => {
    const response = await request(app).get('/auth/google');

    expect(sessionCookieOf(response)).toBeNull();
  });
});

describe('sessions when Redis is down', () => {
  const { google } = useGoogleStub();
  const working = useTestApp({ overrides: { google } });
  const broken = useTestApp({ overrides: { google, redis: unreachableRedis() } });

  it('answers a request that carries a session cookie with 503, not 500', async () => {
    const agent = request.agent(working.app);
    const login = await agent.get('/auth/google');
    const cookie = (sessionCookieOf(login) ?? '').split(';')[0] ?? '';

    const response = await request(broken.app).get('/api/anything').set('Cookie', cookie);

    expect(response.status).toBe(503);
    expect(errorOf(response).code).toBe('SERVICE_UNAVAILABLE');
    expect(response.headers['retry-after']).toBe('5');
    expect(response.text).not.toMatch(/ECONNREFUSED|Stream|127\.0\.0\.1/);
  });

  it('still serves requests that carry no session', async () => {
    const response = await request(broken.app).get('/any/thing');

    expect(response.status).toBe(404);
  });

  it('cannot start a login, and says so instead of redirecting to Google', async () => {
    const response = await request(broken.app).get('/auth/google');

    expect(response.status).toBe(302);
    expect(response.headers.location).toBe(`${DASHBOARD}/login?error=server_error`);
  });
});
