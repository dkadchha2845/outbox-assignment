import type { Express } from 'express';
import request from 'supertest';
import type TestAgent from 'supertest/lib/agent.js';
import type { AuthUser } from '../../src/modules/auth/user.repository.js';
import { TEST_LOGIN_SECRET } from './config.js';
import { dataOf } from './http.js';

export interface SignedIn {
  /** Sends requests with this user's session cookie. */
  agent: TestAgent;
  user: AuthUser;
}

let counter = 0;

/**
 * Signs a user in through the test-only login route and returns an agent that
 * carries their session. The session is an ordinary one; only the way of
 * getting it differs from a Google login.
 */
export async function loginAs(
  app: Express,
  who: { email?: string; name?: string } = {},
): Promise<SignedIn> {
  counter += 1;
  const email = who.email ?? `user-${Date.now().toString(36)}-${counter}@example.com`;
  const agent = request.agent(app);

  const response = await agent
    .post('/auth/test-login')
    .send({ secret: TEST_LOGIN_SECRET, email, ...(who.name ? { name: who.name } : {}) });
  if (response.status !== 200) {
    throw new Error(`Test login failed with ${response.status}: ${response.text}`);
  }

  return { agent, user: dataOf<AuthUser>(response) };
}

/**
 * Two signed-in users, for tests that check one user cannot see or change
 * what belongs to the other.
 */
export async function twoUsers(app: Express): Promise<{ alice: SignedIn; bob: SignedIn }> {
  const alice = await loginAs(app, { email: 'alice@example.com', name: 'Alice' });
  const bob = await loginAs(app, { email: 'bob@example.com', name: 'Bob' });
  return { alice, bob };
}
