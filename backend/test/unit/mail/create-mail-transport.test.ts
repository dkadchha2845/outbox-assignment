import { describe, expect, it } from 'vitest';
import { buildConfig } from '../../../src/config/index.js';
import { parseEnv } from '../../../src/config/env.js';
import { createMailTransport } from '../../../src/modules/mail/index.js';
import { buildMessage } from '../../../src/modules/mail/message.js';
import { SmtpFailure } from '../../../src/modules/mail/smtp-failure.js';
import type { MailSender } from '../../../src/modules/mail/transport.js';
import { TEST_SMTP_CREDENTIALS, useSmtpServer } from '../../helpers/smtp-server.js';

const configWith = (mailTransport: string) =>
  buildConfig(
    parseEnv({
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://app:pw@localhost:5432/app',
      REDIS_URL: 'redis://localhost:6379/1',
      SESSION_SECRET: 'unit-test-session-secret-0123456789-abcdef',
      ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
      MAIL_TRANSPORT: mailTransport,
    }),
  );

const message = buildMessage({
  id: '0192a1b2-c3d4-7e5f-8a6b-0c1d2e3f4a5b',
  recipient: 'john.smith@example.com',
  campaign: { subject: 'Hello', bodyHtml: '<p>Hello</p>', bodyText: 'Hello' },
  sender: { email: 'oliver.brown@ethereal.email', displayName: 'Oliver Brown' },
});

describe('createMailTransport', () => {
  const server = useSmtpServer();
  const passwordsRead: string[] = [];
  const deps = {
    readSmtpPassword: (sender: MailSender) => {
      passwordsRead.push(sender.id);
      return TEST_SMTP_CREDENTIALS.pass;
    },
  };
  const sender = (): MailSender => ({
    id: 'sender-1',
    email: 'oliver.brown@ethereal.email',
    displayName: 'Oliver Brown',
    smtpHost: server().host,
    smtpPort: server().port,
    smtpSecure: false,
    smtpUser: TEST_SMTP_CREDENTIALS.user,
    smtpPassEncrypted: 'ciphertext',
  });

  it('MAIL_TRANSPORT=stream builds the message and contacts nobody', async () => {
    passwordsRead.length = 0;
    const transport = createMailTransport(configWith('stream'), deps);

    const result = await transport.send(sender(), message);

    expect(result.response).toMatch(/not transmitted/);
    expect(server().sessions).toHaveLength(0);
    expect(passwordsRead).toEqual([]);
  });

  it("MAIL_TRANSPORT=smtp connects to the sender's SMTP server", async () => {
    passwordsRead.length = 0;
    const transport = createMailTransport(configWith('smtp'), deps);

    const error = await transport.send(sender(), message).catch((reason: unknown) => reason);

    // It reached the server. It then stopped, because the transport as wired
    // for production will not log in without TLS and this server has none.
    expect(server().sessions).toHaveLength(1);
    expect(passwordsRead).toEqual(['sender-1']);
    expect((error as Error).cause).toBeInstanceOf(SmtpFailure);
    expect((error as Error).cause).toMatchObject({ phase: 'connect' });
    expect(server().sessions[0]?.auth).toBeNull();
    expect(server().accepted).toHaveLength(0);
  });

  it('is the default: an unset MAIL_TRANSPORT means smtp', () => {
    const { MAIL_TRANSPORT: _unset, ...env } = {
      NODE_ENV: 'test',
      DATABASE_URL: 'postgresql://app:pw@localhost:5432/app',
      REDIS_URL: 'redis://localhost:6379/1',
      SESSION_SECRET: 'unit-test-session-secret-0123456789-abcdef',
      ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
      MAIL_TRANSPORT: undefined,
    };

    expect(buildConfig(parseEnv(env)).mail.transport).toBe('smtp');
  });
});
