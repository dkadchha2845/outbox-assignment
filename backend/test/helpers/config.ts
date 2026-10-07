import { buildConfig, type Config } from '../../src/config/index.js';
import { parseEnv } from '../../src/config/env.js';
import { testDatabaseUrl, testRedisUrl } from './env.js';

/** Fixed values used only by tests. They protect nothing. */
const TEST_SESSION_SECRET = 'test-session-secret-0123456789-abcdefghij';
const TEST_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
/** The search alias the tests may use, and empty. Never `emails`, which development uses. */
export const TEST_SEARCH_ALIAS = 'emails-test';
/** Unlocks the test-only login route, which exists only under NODE_ENV=test. */
export const TEST_LOGIN_SECRET = 'test-login-secret-0123456789-abcdefghij';

/**
 * Environment variables for a backend under test: the test database, the test
 * Redis database, no external credentials, and no log output.
 */
export function testEnv(overrides: Record<string, string> = {}): Record<string, string> {
  return {
    NODE_ENV: 'test',
    LOG_LEVEL: 'silent',
    DATABASE_URL: testDatabaseUrl(),
    REDIS_URL: testRedisUrl(),
    SESSION_SECRET: TEST_SESSION_SECRET,
    ENCRYPTION_KEY: TEST_ENCRYPTION_KEY,
    E2E_AUTH_BYPASS_SECRET: TEST_LOGIN_SECRET,
    // An index of the tests' own. The search helper deletes it before each test.
    ELASTICSEARCH_INDEX: TEST_SEARCH_ALIAS,
    // Set to nothing, which counts as not set, so that a developer's own Slack
    // app in the root `.env` is never picked up by a process under test.
    SLACK_CLIENT_ID: '',
    SLACK_CLIENT_SECRET: '',
    SLACK_REDIRECT_URI: '',
    // The same for a developer's own queue-dashboard login.
    BULL_BOARD_USER: '',
    BULL_BOARD_PASSWORD: '',
    ...overrides,
  };
}

export function testConfig(overrides: Record<string, string> = {}): Config {
  return buildConfig(parseEnv(testEnv(overrides)));
}
