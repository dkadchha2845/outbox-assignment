import type { Response } from 'supertest';
import type TestAgent from 'supertest/lib/agent.js';
import { SESSION_KEY_PREFIX } from '../../src/http/middleware/session.js';
import type { RedisClient } from '../../src/redis/client.js';
import type { GoogleStub, IdTokenClaims } from './google-stub.js';

export const SESSION_COOKIE = 'rib.sid';

/** The raw `Set-Cookie` line for the session cookie, if the response set one. */
export function sessionCookieOf(response: Response): string | null {
  const header = response.headers['set-cookie'] as string[] | string | undefined;
  const lines = Array.isArray(header) ? header : header ? [header] : [];
  return lines.find((line) => line.startsWith(`${SESSION_COOKIE}=`)) ?? null;
}

/** The session ID inside a session cookie (the cookie value is `s:<id>.<signature>`). */
export function sessionIdOf(response: Response): string | null {
  const cookie = sessionCookieOf(response);
  if (!cookie) return null;
  const value = decodeURIComponent(cookie.slice(SESSION_COOKIE.length + 1).split(';')[0] ?? '');
  return /^s:([^.]+)\./.exec(value)?.[1] ?? null;
}

/** What the server has stored for a session ID, or null if there is no such session. */
export async function storedSession(
  redis: RedisClient,
  sessionId: string,
): Promise<Record<string, unknown> | null> {
  const raw = await redis.get(SESSION_KEY_PREFIX + sessionId);
  return raw ? (JSON.parse(raw) as Record<string, unknown>) : null;
}

export interface GoogleLoginResult {
  /** Response of GET /auth/google. */
  begin: Response;
  /** Response of GET /auth/google/callback. */
  callback: Response;
}

/**
 * Drives the whole login the way a browser would: start, be redirected to
 * Google, approve there, come back with the code. The agent keeps the cookies.
 */
export async function loginWithGoogle(
  agent: TestAgent,
  stub: GoogleStub,
  claims: IdTokenClaims = {},
): Promise<GoogleLoginResult> {
  const begin = await agent.get('/auth/google');
  const authorizationUrl = begin.headers.location ?? '';
  const state = new URL(authorizationUrl).searchParams.get('state') ?? '';
  const code = stub.approve(authorizationUrl, claims);

  const callback = await agent.get('/auth/google/callback').query({ code, state });
  return { begin, callback };
}
