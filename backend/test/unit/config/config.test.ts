import { describe, expect, it } from 'vitest';
import { parseEnv } from '../../../src/config/env.js';
import { apiConfigProblems, buildConfig, describeConfig } from '../../../src/config/index.js';

const SESSION_SECRET = 'unit-test-session-secret-0123456789-abcdef';
const ENCRYPTION_KEY = Buffer.alloc(32, 1).toString('base64');

/** The smallest environment the backend accepts. */
const minimal = {
  DATABASE_URL: 'postgresql://app:pw@db.internal:5432/app',
  REDIS_URL: 'redis://:pw@cache.internal:6379/0',
  SESSION_SECRET,
  ENCRYPTION_KEY,
};

const configFrom = (overrides: Record<string, string> = {}) =>
  buildConfig(parseEnv({ ...minimal, ...overrides }));

describe('buildConfig', () => {
  it('applies the documented defaults', () => {
    const config = configFrom();

    expect(config.env).toBe('development');
    expect(config.http.port).toBe(4000);
    expect(config.http.frontendOrigin).toBe('http://localhost:5173');
    expect(config.worker).toEqual({
      concurrency: 5,
      emailJobAttempts: 4,
      lockDurationMs: 30_000,
      // The SMTP time limit (60 s) plus the grace for recording the result.
      claimStaleAfterMs: 70_000,
    });
    expect(config.mail.sendTimeoutMs).toBe(60_000);
    expect(config.sending).toEqual({ windowMs: 3_600_000, maxPerWindow: 200, minDelayMs: 2000 });
    expect(config.limits).toEqual({ maxRecipientsPerCampaign: 10_000, maxUploadBytes: 1_048_576 });
    expect(config.mail.transport).toBe('smtp');
    expect(config.elasticsearch).toEqual({
      url: 'http://localhost:9200',
      index: 'emails',
      apiKey: null,
    });
  });

  it('takes throttling values from the environment, not from code', () => {
    const config = configFrom({
      WORKER_CONCURRENCY: '25',
      MIN_SEND_DELAY_MS: '5000',
      MAX_EMAILS_PER_HOUR_PER_SENDER: '50',
      RATE_LIMIT_WINDOW_MS: '60000',
    });

    expect(config.worker.concurrency).toBe(25);
    expect(config.sending).toEqual({ windowMs: 60_000, maxPerWindow: 50, minDelayMs: 5000 });
  });

  it('reduces the frontend URL to its origin', () => {
    expect(configFrom({ FRONTEND_URL: 'https://app.example.com/' }).http.frontendOrigin).toBe(
      'https://app.example.com',
    );
  });

  it('decodes the encryption key to 32 bytes', () => {
    const { encryptionKey } = configFrom();

    expect(Buffer.isBuffer(encryptionKey)).toBe(true);
    expect(encryptionKey).toHaveLength(32);
  });

  describe('session cookie', () => {
    it('is not marked Secure for a plain-HTTP local frontend', () => {
      expect(configFrom().session.cookieSecure).toBe(false);
    });

    it('is marked Secure when the frontend is served over HTTPS', () => {
      expect(configFrom({ FRONTEND_URL: 'https://app.example.com' }).session.cookieSecure).toBe(
        true,
      );
    });

    it('lasts seven days', () => {
      expect(configFrom().session.ttlMs).toBe(7 * 24 * 60 * 60 * 1000);
    });
  });

  describe('optional integrations', () => {
    it('are null when their credentials are absent', () => {
      const config = configFrom();

      expect(config.google).toBeNull();
      expect(config.slack).toBeNull();
      expect(config.bullBoard).toBeNull();
      expect(config.mail.ethereal.defaultAccount).toBeNull();
      expect(config.e2eAuthBypassSecret).toBeNull();
    });

    it('are populated when their credentials are present', () => {
      const config = configFrom({
        GOOGLE_CLIENT_ID: 'google-id',
        GOOGLE_CLIENT_SECRET: 'google-secret',
        SLACK_CLIENT_ID: 'slack-id',
        SLACK_CLIENT_SECRET: 'slack-secret',
        SLACK_REDIRECT_URI: 'https://tunnel.example.com/api/slack/callback',
        BULL_BOARD_USER: 'admin',
        BULL_BOARD_PASSWORD: 'a-long-dashboard-password',
        ETHEREAL_USER: 'someone@ethereal.email',
        ETHEREAL_PASS: 'mailbox-password',
      });

      expect(config.google).toEqual({
        clientId: 'google-id',
        clientSecret: 'google-secret',
        callbackUrl: 'http://localhost:4000/auth/google/callback',
      });
      expect(config.slack).toMatchObject({ clientId: 'slack-id', apiBaseUrl: 'https://slack.com' });
      expect(config.bullBoard).toEqual({ user: 'admin', password: 'a-long-dashboard-password' });
      expect(config.mail.ethereal.defaultAccount).toEqual({
        user: 'someone@ethereal.email',
        pass: 'mailbox-password',
      });
    });
  });

  it('cannot be modified after it is built', () => {
    const config = configFrom();

    expect(Object.isFrozen(config)).toBe(true);
    expect(Object.isFrozen(config.sending)).toBe(true);
    expect(() => {
      (config.sending as { maxPerWindow: number }).maxPerWindow = 1_000_000;
    }).toThrow(TypeError);
    expect(config.sending.maxPerWindow).toBe(200);
  });
});

describe('describeConfig', () => {
  it('contains no secret and no credential from a connection URL', () => {
    const config = configFrom({
      GOOGLE_CLIENT_ID: 'google-id',
      GOOGLE_CLIENT_SECRET: 'google-secret-value',
      BULL_BOARD_USER: 'admin',
      BULL_BOARD_PASSWORD: 'dashboard-password-value',
    });

    const summary = JSON.stringify(describeConfig(config));

    for (const secret of [
      SESSION_SECRET,
      ENCRYPTION_KEY,
      'google-secret-value',
      'dashboard-password-value',
      ':pw@',
      'app:pw',
    ]) {
      expect(summary).not.toContain(secret);
    }
    expect(summary).toContain('db.internal:5432');
    expect(summary).toContain('"googleLogin":"configured"');
    expect(summary).toContain('"slack":"not configured"');
  });
});

/**
 * Rules for the API alone. The worker reads the same environment and none of
 * these would be a mistake there.
 */
describe('apiConfigProblems', () => {
  const hosted = {
    NODE_ENV: 'production',
    FRONTEND_URL: 'https://app.example.com',
    TRUST_PROXY: '1',
    GOOGLE_CLIENT_ID: 'google-id',
    GOOGLE_CLIENT_SECRET: 'google-secret',
    GOOGLE_CALLBACK_URL: 'https://app.example.com/auth/google/callback',
  };

  it('finds nothing wrong with the development defaults', () => {
    expect(apiConfigProblems(configFrom())).toEqual([]);
  });

  it('finds nothing wrong with a complete hosted configuration', () => {
    expect(apiConfigProblems(configFrom(hosted))).toEqual([]);
  });

  it('refuses an https dashboard with no trusted proxy, where the session cookie is never set', () => {
    const { TRUST_PROXY: _unset, ...untrusting } = hosted;

    expect(apiConfigProblems(configFrom(untrusting))).toEqual([
      'TRUST_PROXY: must be at least 1 when FRONTEND_URL is https; ' +
        'without it the session cookie is never set and nobody can log in',
    ]);
  });

  it('applies that outside production too, because the cookie is Secure there as well', () => {
    const problems = apiConfigProblems(configFrom({ FRONTEND_URL: 'https://tunnel.example.com' }));

    expect(problems).toHaveLength(1);
    expect(problems[0]).toMatch(/^TRUST_PROXY: /);
  });

  it('refuses the development callback address in production', () => {
    const { GOOGLE_CALLBACK_URL: _unset, ...withDefaultCallback } = hosted;

    expect(apiConfigProblems(configFrom(withDefaultCallback))).toEqual([
      'GOOGLE_CALLBACK_URL: must be set to an https URL in production',
    ]);
  });

  it('leaves the development callback address alone in development', () => {
    const config = configFrom({
      GOOGLE_CLIENT_ID: 'google-id',
      GOOGLE_CLIENT_SECRET: 'google-secret',
    });

    expect(apiConfigProblems(config)).toEqual([]);
  });
});
