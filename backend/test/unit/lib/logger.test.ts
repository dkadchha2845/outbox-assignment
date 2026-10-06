import { describe, expect, it } from 'vitest';
import { captureLogs } from '../../helpers/logs.js';

describe('logger', () => {
  it('writes one JSON object per line with a time, a level, a service, and an event', () => {
    const logs = captureLogs();

    logs.logger.info({ event: 'EMAIL_SENT', emailId: 'e-1', campaignId: 'c-1', senderId: 's-1' });

    const [line] = logs.lines();
    expect(line).toMatchObject({
      level: 'info',
      service: 'test',
      event: 'EMAIL_SENT',
      emailId: 'e-1',
      campaignId: 'c-1',
      senderId: 's-1',
    });
    expect(String(line?.time)).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    expect(logs.raw().trimEnd().split('\n')).toHaveLength(1);
  });

  it('respects the configured level', () => {
    const logs = captureLogs('info');

    logs.logger.debug({ event: 'DB_QUERY', sql: 'SELECT 1' });
    logs.logger.info({ event: 'API_STARTED' });

    expect(logs.lines().map((line) => line.event)).toEqual(['API_STARTED']);
  });

  it('adds bound fields to every line of a child logger', () => {
    const logs = captureLogs();
    const child = logs.logger.child({ requestId: 'req-1', jobId: 'email-1' });

    child.info({ event: 'EMAIL_JOB_STARTED' });
    child.warn({ event: 'EMAIL_RATE_LIMITED' });

    expect(logs.lines()).toHaveLength(2);
    for (const line of logs.lines()) {
      expect(line).toMatchObject({ requestId: 'req-1', jobId: 'email-1' });
    }
  });

  it('logs an error with its message, type, and stack', () => {
    const logs = captureLogs();

    logs.logger.error({ event: 'UNEXPECTED_ERROR', err: new TypeError('boom') });

    const [line] = logs.lines();
    expect(line?.err).toMatchObject({ type: 'TypeError', message: 'boom' });
    expect(String((line?.err as { stack?: string }).stack)).toContain('TypeError: boom');
  });

  describe('redaction', () => {
    const SECRET = 'do-not-log-this-value';

    it.each([
      'password',
      'pass',
      'secret',
      'token',
      'apiKey',
      'authorization',
      'cookie',
      'set-cookie',
      'accessToken',
      'access_token',
      'refreshToken',
      'idToken',
      'clientSecret',
      'client_secret',
      'codeVerifier',
      'sessionSecret',
      'encryptionKey',
      'webhookUrl',
      'webhook_url',
      'smtpPass',
      'smtpPassEncrypted',
      'webhookUrlEncrypted',
      'accessTokenEncrypted',
    ])('hides "%s" at the top level and nested one and two levels down', (field) => {
      const logs = captureLogs();

      logs.logger.info({
        event: 'HTTP_REQUEST',
        [field]: SECRET,
        sender: { [field]: SECRET, email: 'visible@example.com' },
        req: { headers: { [field]: SECRET, 'user-agent': 'visible-agent' } },
      });

      expect(logs.raw()).not.toContain(SECRET);
      expect(logs.raw()).toContain('[REDACTED]');
      // Redaction removes the value, not the neighbouring fields.
      expect(logs.raw()).toContain('visible@example.com');
      expect(logs.raw()).toContain('visible-agent');
    });

    it('hides the secrets in the kind of objects that get logged by accident', () => {
      const logs = captureLogs();

      logs.logger.info({
        event: 'HTTP_REQUEST',
        headers: { cookie: `rib.sid=${SECRET}`, authorization: `Bearer ${SECRET}` },
        slackConnection: { teamName: 'Outbox Labs', webhookUrlEncrypted: SECRET },
        config: { session: { secret: SECRET }, google: { clientSecret: SECRET } },
        smtp: { host: 'smtp.ethereal.email', auth: { user: 'u@ethereal.email', pass: SECRET } },
      });

      expect(logs.raw()).not.toContain(SECRET);
      expect(logs.raw()).toContain('Outbox Labs');
      expect(logs.raw()).toContain('smtp.ethereal.email');
    });

    it('does not hide ordinary fields that merely resemble secret names', () => {
      const logs = captureLogs();

      logs.logger.info({ event: 'EMAIL_FAILED', failureCode: 'SMTP_PERMANENT', passed: 3 });

      expect(logs.lines()[0]).toMatchObject({ failureCode: 'SMTP_PERMANENT', passed: 3 });
    });
  });
});
