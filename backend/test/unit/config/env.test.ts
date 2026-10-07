import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { envVariables, EnvValidationError, parseEnv } from '../../../src/config/env.js';

const SESSION_SECRET = 'unit-test-session-secret-0123456789-abcdef';
const ENCRYPTION_KEY = Buffer.alloc(32, 1).toString('base64');

const minimal = {
  DATABASE_URL: 'postgresql://app:pw@localhost:5432/app',
  REDIS_URL: 'redis://localhost:6379/0',
  SESSION_SECRET,
  ENCRYPTION_KEY,
};

const production = {
  ...minimal,
  NODE_ENV: 'production',
  FRONTEND_URL: 'https://app.example.com',
  GOOGLE_CLIENT_ID: 'google-id',
  GOOGLE_CLIENT_SECRET: 'google-secret',
};

/** The problems reported for an environment, or [] if it is accepted. */
function problemsOf(source: Record<string, string | undefined>): string[] {
  try {
    parseEnv(source);
    return [];
  } catch (error) {
    if (error instanceof EnvValidationError) return error.problems;
    throw error;
  }
}

describe('parseEnv', () => {
  it('accepts the minimal environment', () => {
    expect(problemsOf(minimal)).toEqual([]);
  });

  it('converts numeric variables to numbers', () => {
    const env = parseEnv({ ...minimal, PORT: '8080', WORKER_CONCURRENCY: '12' });

    expect(env.PORT).toBe(8080);
    expect(env.WORKER_CONCURRENCY).toBe(12);
  });

  it('treats an empty value as not set', () => {
    const env = parseEnv({ ...minimal, PORT: '', GOOGLE_CLIENT_ID: '   ' });

    expect(env.PORT).toBe(4000);
    expect(env.GOOGLE_CLIENT_ID).toBeUndefined();
  });

  describe('required variables', () => {
    it.each(['DATABASE_URL', 'REDIS_URL', 'SESSION_SECRET', 'ENCRYPTION_KEY'] as const)(
      'reports %s as required when it is missing',
      (name) => {
        expect(problemsOf({ ...minimal, [name]: undefined })).toEqual([`${name}: is required`]);
      },
    );

    it('reports every problem at once, not only the first', () => {
      expect(problemsOf({})).toEqual([
        'DATABASE_URL: is required',
        'REDIS_URL: is required',
        'SESSION_SECRET: is required',
        'ENCRYPTION_KEY: is required',
      ]);
    });
  });

  describe('malformed values', () => {
    it.each([
      ['PORT', 'eighty'],
      ['PORT', '70000'],
      ['PORT', '80.5'],
      ['NODE_ENV', 'staging'],
      ['LOG_LEVEL', 'verbose'],
      ['DATABASE_URL', 'mysql://localhost/app'],
      ['DATABASE_URL', 'not a url'],
      ['REDIS_URL', 'http://localhost:6379'],
      ['FRONTEND_URL', 'localhost:5173'],
      ['FRONTEND_URL', 'not a url'],
      ['FRONTEND_URL', 'ftp://files.example.com'],
      ['FRONTEND_URL', 'http://localhost:5173?next=/'],
      ['FRONTEND_URL', 'http://localhost:5173/app'],
      ['SESSION_SECRET', 'too-short'],
      ['ENCRYPTION_KEY', Buffer.alloc(16, 1).toString('base64')],
      ['ENCRYPTION_KEY', 'definitely-not-base64-of-32-bytes'],
      ['WORKER_CONCURRENCY', '0'],
      ['WORKER_CONCURRENCY', '-3'],
      ['MAX_EMAILS_PER_HOUR_PER_SENDER', '0'],
      ['MIN_SEND_DELAY_MS', '-1'],
      ['RATE_LIMIT_WINDOW_MS', '10'],
      ['EMAIL_JOB_ATTEMPTS', '0'],
      ['MAIL_TRANSPORT', 'sendgrid'],
      ['ELASTICSEARCH_INDEX', 'Emails Index'],
    ])('rejects %s=%s', (name, value) => {
      const problems = problemsOf({ ...minimal, [name]: value });

      expect(problems).toHaveLength(1);
      expect(problems[0]).toMatch(new RegExp(`^${name}: `));
    });

    it('never puts a rejected value in the message', () => {
      const secret = 'sk-short';
      let message = '';
      try {
        parseEnv({ ...minimal, SESSION_SECRET: secret });
      } catch (error) {
        message = String(error);
      }

      expect(message).toContain('SESSION_SECRET');
      expect(message).not.toContain(secret);
    });
  });

  describe('credentials that belong together', () => {
    it.each([
      [{ GOOGLE_CLIENT_ID: 'id' }, 'GOOGLE_CLIENT_SECRET'],
      [{ GOOGLE_CLIENT_SECRET: 'secret' }, 'GOOGLE_CLIENT_ID'],
      [{ SLACK_CLIENT_ID: 'id', SLACK_CLIENT_SECRET: 'secret' }, 'SLACK_REDIRECT_URI'],
      [{ SLACK_REDIRECT_URI: 'https://t.example.com/api/slack/callback' }, 'SLACK_CLIENT_ID'],
      [{ ETHEREAL_USER: 'someone@ethereal.email' }, 'ETHEREAL_PASS'],
      [{ BULL_BOARD_USER: 'admin' }, 'BULL_BOARD_PASSWORD'],
    ])('rejects %o and names the missing %s', (partial, missing) => {
      const problems = problemsOf({ ...minimal, ...partial });

      expect(problems.some((problem) => problem.startsWith(`${missing}: is required when`))).toBe(
        true,
      );
    });

    it('rejects an Ethereal username that is not an address, without repeating it', () => {
      const problems = problemsOf({ ...minimal, ETHEREAL_USER: 'maud', ETHEREAL_PASS: 'pw' });

      expect(problems).toHaveLength(1);
      expect(problems[0]).toMatch(/^ETHEREAL_USER: /);
      expect(problems[0]).not.toContain('maud');
    });

    it('accepts a complete group', () => {
      expect(
        problemsOf({
          ...minimal,
          SLACK_CLIENT_ID: 'id',
          SLACK_CLIENT_SECRET: 'secret',
          SLACK_REDIRECT_URI: 'https://t.example.com/api/slack/callback',
        }),
      ).toEqual([]);
    });
  });

  describe('the test-only login bypass', () => {
    const secret = 'e2e-bypass-secret-0123456789-abcdefghij';

    it('is accepted when NODE_ENV is test', () => {
      expect(problemsOf({ ...minimal, NODE_ENV: 'test', E2E_AUTH_BYPASS_SECRET: secret })).toEqual(
        [],
      );
    });

    it.each(['development', 'production'])('is refused when NODE_ENV is %s', (nodeEnv) => {
      const base = nodeEnv === 'production' ? production : minimal;
      const problems = problemsOf({ ...base, NODE_ENV: nodeEnv, E2E_AUTH_BYPASS_SECRET: secret });

      expect(problems).toEqual(['E2E_AUTH_BYPASS_SECRET: is only allowed when NODE_ENV is "test"']);
    });
  });

  describe('production', () => {
    it('accepts a complete production environment', () => {
      expect(problemsOf(production)).toEqual([]);
    });

    it('refuses the stream mail transport, which sends nothing', () => {
      expect(problemsOf({ ...production, MAIL_TRANSPORT: 'stream' })).toEqual([
        'MAIL_TRANSPORT: must be "smtp" in production; "stream" sends nothing',
      ]);
    });

    it('requires Google login to be configured', () => {
      const { GOOGLE_CLIENT_ID: _id, GOOGLE_CLIENT_SECRET: _secret, ...withoutGoogle } = production;

      expect(problemsOf(withoutGoogle)).toEqual([
        'GOOGLE_CLIENT_ID: is required in production; without it nobody can log in',
      ]);
    });

    it('requires an https frontend', () => {
      expect(problemsOf({ ...production, FRONTEND_URL: 'http://app.example.com' })).toEqual([
        'FRONTEND_URL: must use https in production',
      ]);
    });

    it('refuses a redirected Slack API', () => {
      expect(problemsOf({ ...production, SLACK_API_BASE_URL: 'https://evil.example.com' })).toEqual(
        ['SLACK_API_BASE_URL: must not be overridden in production'],
      );
    });

    it('refuses a short queue dashboard password', () => {
      expect(
        problemsOf({ ...production, BULL_BOARD_USER: 'admin', BULL_BOARD_PASSWORD: 'short' }),
      ).toEqual(['BULL_BOARD_PASSWORD: must be at least 12 characters in production']);
    });
  });
});

/**
 * .env.example is the user-facing documentation of the configuration. These
 * tests fail when a variable is added to the schema but not documented, or
 * documented but no longer read.
 */
describe('.env.example', () => {
  const examplePath = fileURLToPath(new URL('../../../../.env.example', import.meta.url));
  const lines = readFileSync(examplePath, 'utf8').split('\n');

  /** Variables that appear as `NAME=...`, whether the line is commented out or not. */
  const documented = new Set(
    lines.flatMap((line) => /^#?\s?([A-Z][A-Z0-9_]*)=/.exec(line)?.[1] ?? []),
  );
  /** Variables set by an uncommented line, with their values. */
  const active = Object.fromEntries(
    lines.flatMap((line) => {
      const match = /^([A-Z][A-Z0-9_]*)=(.*)$/.exec(line);
      return match ? [[match[1], match[2]]] : [];
    }),
  ) as Record<string, string>;

  /** Read by Docker Compose, the test suites, or the seed; not by the application. */
  const toolingOnly = new Set([
    'POSTGRES_PORT',
    'REDIS_PORT',
    'ELASTICSEARCH_PORT',
    'POSTGRES_USER',
    'POSTGRES_PASSWORD',
    'POSTGRES_DB',
    'TEST_DATABASE_URL',
    'TEST_REDIS_URL',
    'SEED_USER_EMAIL',
    'LIVE_ETHEREAL_TESTS',
    'DOCKER_OUTAGE_TESTS',
  ]);

  const schemaVariables = Object.keys(envVariables.shape);

  it('documents every variable the backend reads', () => {
    expect(schemaVariables.filter((name) => !documented.has(name))).toEqual([]);
  });

  it('documents no variable that nothing reads', () => {
    const known = new Set([...schemaVariables, ...toolingOnly]);

    expect([...documented].filter((name) => !known.has(name))).toEqual([]);
  });

  it('contains no secret values', () => {
    expect(active.SESSION_SECRET).toBe('');
    expect(active.ENCRYPTION_KEY).toBe('');
    for (const name of schemaVariables.filter((n) => /SECRET|PASS|KEY/.test(n))) {
      expect(active[name] ?? '', `${name} must be blank in .env.example`).toBe('');
    }
  });

  it('is a working configuration once the two secrets are filled in', () => {
    expect(problemsOf({ ...active, SESSION_SECRET, ENCRYPTION_KEY })).toEqual([]);
  });

  it('asks for exactly the secrets when used as is', () => {
    expect(problemsOf(active)).toEqual([
      'SESSION_SECRET: is required',
      'ENCRYPTION_KEY: is required',
    ]);
  });
});
