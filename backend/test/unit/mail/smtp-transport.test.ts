import { createServer } from 'node:net';
import { createTransport } from 'nodemailer';
import { describe, expect, it } from 'vitest';
import { buildMessage } from '../../../src/modules/mail/message.js';
import {
  createSmtpTransport,
  DEFAULT_SMTP_TIMEOUTS,
  previewUrlOf,
  smtpConnectionOptions,
  type SmtpTimeouts,
} from '../../../src/modules/mail/smtp.transport.js';
import { SmtpFailure } from '../../../src/modules/mail/smtp-failure.js';
import {
  MailSendError,
  type MailSender,
  type MailTransport,
} from '../../../src/modules/mail/transport.js';
import { TEST_SMTP_CREDENTIALS, useSmtpServer } from '../../helpers/smtp-server.js';

/**
 * The real SMTP transport against a local SMTP server that can be told to
 * misbehave. No Nodemailer internals are replaced: these are real TCP
 * conversations.
 */

const EMAIL_ID = '0192a1b2-c3d4-7e5f-8a6b-0c1d2e3f4a5b';
const message = buildMessage({
  id: EMAIL_ID,
  recipient: 'john.smith@example.com',
  campaign: {
    subject: 'Meeting follow-up',
    bodyHtml: '<p>Hi <strong>John</strong>, just following up.</p>',
    bodyText: 'Hi John, just following up.',
  },
  sender: { email: 'oliver.brown@ethereal.email', displayName: 'Oliver Brown' },
});

/** Short, so a test of a timeout takes milliseconds, not the production ten seconds. */
const FAST: Partial<SmtpTimeouts> = { connectionMs: 400, greetingMs: 300, socketMs: 300 };

describe('smtpConnectionOptions', () => {
  const settings = { timeouts: DEFAULT_SMTP_TIMEOUTS, requireTls: true };
  const submission = { smtpHost: 'smtp.ethereal.email', smtpPort: 587, smtpSecure: false };

  it('connects in plain text on the submission port and insists on upgrading to TLS', () => {
    expect(smtpConnectionOptions(submission, settings)).toMatchObject({
      host: 'smtp.ethereal.email',
      port: 587,
      secure: false,
      requireTLS: true,
    });
  });

  it('uses TLS from the first byte when the sender is configured that way', () => {
    expect(
      smtpConnectionOptions({ ...submission, smtpPort: 465, smtpSecure: true }, settings),
    ).toMatchObject({ port: 465, secure: true, requireTLS: false });
  });

  it('refuses old TLS versions and keeps certificate checking on', () => {
    const options = smtpConnectionOptions(submission, settings);

    expect(options.tls).toEqual({ minVersion: 'TLSv1.2' });
    expect(options.tls).not.toHaveProperty('rejectUnauthorized');
  });

  it('bounds every wait: name lookup, connecting, the greeting, and silence', () => {
    expect(smtpConnectionOptions(submission, settings)).toMatchObject({
      dnsTimeout: 10_000,
      connectionTimeout: 10_000,
      greetingTimeout: 10_000,
      socketTimeout: 20_000,
    });
  });

  it('holds no credentials and turns no logging on', () => {
    const options = smtpConnectionOptions(submission, settings);

    expect(Object.keys(options).sort()).toEqual([
      'connectionTimeout',
      'dnsTimeout',
      'greetingTimeout',
      'host',
      'port',
      'requireTLS',
      'secure',
      'socketTimeout',
      'tls',
    ]);
  });
});

describe('previewUrlOf', () => {
  it("builds the Ethereal inbox address from Ethereal's acceptance reply", () => {
    expect(
      previewUrlOf(
        '250 Accepted [STATUS=new MSGID=asUwRz.LazyYOI3easUwTFz99noLdObXAAAAAZeW46IXzHloHXPswLliTNI]',
      ),
    ).toBe(
      'https://ethereal.email/message/asUwRz.LazyYOI3easUwTFz99noLdObXAAAAAZeW46IXzHloHXPswLliTNI',
    );
  });

  it.each([
    ['an ordinary acceptance', '250 2.0.0 OK: queued as 4F3A91C2'],
    ['an empty reply', ''],
    ['a status with no message ID', '250 Accepted [STATUS=new]'],
    ['an ID with markup in it', '250 Accepted [STATUS=new MSGID="><script>alert(1)</script>]'],
    ['an ID that climbs out of the path', '250 Accepted [STATUS=new MSGID=../../login?next=evil]'],
    ['an ID with a query string', '250 Accepted [STATUS=new MSGID=abc?redirect=//evil.example]'],
    ['an absurdly long ID', `250 Accepted [STATUS=new MSGID=${'a'.repeat(5000)}]`],
  ])('is null for %s', (_name, response) => {
    expect(previewUrlOf(response)).toBeNull();
  });
});

describe('SMTP transport', () => {
  const server = useSmtpServer();

  const sender = (overrides: Partial<MailSender> = {}): MailSender => ({
    id: 'sender-1',
    email: 'oliver.brown@ethereal.email',
    displayName: 'Oliver Brown',
    smtpHost: server().host,
    smtpPort: server().port,
    smtpSecure: false,
    smtpUser: TEST_SMTP_CREDENTIALS.user,
    smtpPassEncrypted: 'ciphertext-of-the-password',
    ...overrides,
  });

  /** A transport that may talk to the local server, which has no TLS. */
  const transport = (
    options: Partial<Parameters<typeof createSmtpTransport>[0]> = {},
  ): MailTransport =>
    createSmtpTransport({
      readPassword: () => TEST_SMTP_CREDENTIALS.pass,
      requireTls: false,
      timeouts: FAST,
      ...options,
    });

  /**
   * What went wrong in the SMTP conversation of a send that failed: the cause
   * of the error the transport throws. (What that error says to do about it
   * is the subject of classify-error.test.ts.)
   */
  const failureOf = async (sending: Promise<unknown>): Promise<SmtpFailure> => {
    const error = await sending.then(
      () => {
        throw new Error('Expected the send to fail.');
      },
      (reason: unknown) => reason,
    );
    expect(error).toBeInstanceOf(MailSendError);
    const { cause } = error as MailSendError;
    expect(cause).toBeInstanceOf(SmtpFailure);
    return cause as SmtpFailure;
  };

  const closed = async (): Promise<void> => {
    for (let i = 0; i < 100 && server().openConnections() > 0; i += 1) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    expect(server().openConnections()).toBe(0);
  };

  describe('a successful send', () => {
    it('logs in as the sender and delivers the message to the recipient', async () => {
      const result = await transport().send(sender(), message);

      expect(server().sessions).toHaveLength(1);
      expect(server().sessions[0]?.auth).toEqual(TEST_SMTP_CREDENTIALS);
      expect(server().accepted).toHaveLength(1);
      expect(server().accepted[0]).toMatchObject({
        from: 'oliver.brown@ethereal.email',
        to: ['john.smith@example.com'],
      });
      expect(result).toEqual({
        messageId: `<${EMAIL_ID}@ethereal.email>`,
        response: '250 2.0.0 Accepted',
        previewUrl: null,
      });
    });

    it("returns the server's own reply, and the preview address when the reply carries one", async () => {
      server().at('BODY', '250 Accepted [STATUS=new MSGID=Zx9.abc-DEF_123]');

      const result = await transport().send(sender(), message);

      expect(result).toEqual({
        messageId: `<${EMAIL_ID}@ethereal.email>`,
        response: '250 Accepted [STATUS=new MSGID=Zx9.abc-DEF_123]',
        previewUrl: 'https://ethereal.email/message/Zx9.abc-DEF_123',
      });
    });

    it('holds the conversation in order and says goodbye', async () => {
      await transport().send(sender(), message);
      await closed();

      expect(server().sessions[0]?.commands.map((line) => line.split(/[ :]/)[0])).toEqual([
        'EHLO',
        'AUTH',
        'MAIL',
        'RCPT',
        'DATA',
        'QUIT',
      ]);
    });

    it('sends a message with our Message-ID, a display name, and text and HTML parts', async () => {
      await transport().send(sender(), message);

      const raw = server().accepted[0]?.raw ?? '';
      expect(raw).toContain(`Message-ID: <${EMAIL_ID}@ethereal.email>`);
      expect(raw).toContain('From: Oliver Brown <oliver.brown@ethereal.email>');
      expect(raw).toContain('To: john.smith@example.com');
      expect(raw).toContain('Subject: Meeting follow-up');
      expect(raw).toMatch(/Content-Type: multipart\/alternative/);
      expect(raw).toMatch(/Content-Type: text\/plain/);
      expect(raw).toMatch(/Content-Type: text\/html/);
      expect(raw).toContain('Hi John, just following up.');
      expect(raw).toContain('<p>Hi <strong>John</strong>, just following up.</p>');
    });

    it('delivers a body line that starts with a dot intact', async () => {
      await transport().send(sender(), { ...message, text: 'first\n.hidden\n..two dots\nlast' });

      expect(server().accepted[0]?.raw).toContain('first\r\n.hidden\r\n..two dots\r\nlast');
    });

    it('uses one connection per message and leaves none open', async () => {
      const smtp = transport();

      await smtp.send(sender(), message);
      await smtp.send(sender(), message);
      await smtp.send(sender(), message);
      await closed();

      expect(server().sessions).toHaveLength(3);
      expect(server().accepted).toHaveLength(3);
    });

    it('sends several messages at the same time, each on its own connection', async () => {
      const smtp = transport();

      await Promise.all(Array.from({ length: 8 }, () => smtp.send(sender(), message)));

      expect(server().sessions).toHaveLength(8);
      expect(server().accepted).toHaveLength(8);
    });
  });

  describe('the password', () => {
    it('is read once per send, immediately before logging in, for that sender', async () => {
      const read: string[] = [];
      const smtp = transport({
        readPassword: (from) => {
          read.push(from.id);
          return TEST_SMTP_CREDENTIALS.pass;
        },
      });

      await smtp.send(sender({ id: 'a' }), message);
      await smtp.send(sender({ id: 'b' }), message);

      expect(read).toEqual(['a', 'b']);
    });

    it('that cannot be read fails the send for good, without contacting the server', async () => {
      const smtp = transport({
        readPassword: () => {
          throw new Error('The stored secret could not be decrypted.');
        },
      });

      const error = await smtp.send(sender(), message).catch((reason: unknown) => reason);

      expect(error).toBeInstanceOf(MailSendError);
      expect(error).toMatchObject({
        kind: 'permanent',
        message: "The sender's mailbox password could not be read.",
      });
      expect(server().sessions).toHaveLength(0);
    });

    it('never appears in a failure', async () => {
      server().at('MAIL', '550 5.7.1 Sender rejected');

      const failure = await failureOf(transport().send(sender(), message));

      expect(JSON.stringify(failure, Object.getOwnPropertyNames(failure))).not.toContain(
        TEST_SMTP_CREDENTIALS.pass,
      );
      expect(String(failure.stack)).not.toContain(TEST_SMTP_CREDENTIALS.pass);
    });

    it('is not sent to a server that offers no encryption, unless a test allows it', async () => {
      const failure = await failureOf(transport({ requireTls: true }).send(sender(), message));

      expect(failure.phase).toBe('connect');
      expect(server().sessions[0]?.auth).toBeNull();
      expect(server().sessions[0]?.commands.some((line) => line.startsWith('AUTH'))).toBe(false);
      expect(server().accepted).toHaveLength(0);
    });
  });

  describe('a failed send reports how far the conversation had got', () => {
    it('connect: nothing is listening', async () => {
      const probe = createServer();
      await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve));
      const port = (probe.address() as { port: number }).port;
      await new Promise((resolve) => probe.close(resolve));

      const failure = await failureOf(transport().send(sender({ smtpPort: port }), message));

      expect(failure).toMatchObject({ phase: 'connect', code: 'ESOCKET' });
      expect(failure.responseCode).toBeUndefined();
    });

    it('connect: the server closes the connection instead of greeting', async () => {
      server().at('greeting', 'drop');

      expect(await failureOf(transport().send(sender(), message))).toMatchObject({
        phase: 'connect',
        code: 'ECONNECTION',
      });
    });

    it('connect: the server never greets', async () => {
      server().at('greeting', 'silent');
      const startedAt = Date.now();

      const failure = await failureOf(transport().send(sender(), message));

      expect(failure).toMatchObject({ phase: 'connect', code: 'ETIMEDOUT' });
      expect(Date.now() - startedAt).toBeLessThan(2000);
    });

    it('connect: the server greets with a refusal', async () => {
      server().at('greeting', '421 4.3.2 Service not available');

      expect(await failureOf(transport().send(sender(), message))).toMatchObject({
        phase: 'connect',
        responseCode: 421,
      });
    });

    it('login: the server rejects the password', async () => {
      const smtp = transport({ readPassword: () => 'wrong-password' });

      const failure = await failureOf(smtp.send(sender(), message));

      expect(failure).toMatchObject({ phase: 'login', code: 'EAUTH', responseCode: 535 });
      expect(server().sessions[0]?.commands.some((line) => line.startsWith('MAIL'))).toBe(false);
    });

    it('login: the connection drops during authentication', async () => {
      server().at('AUTH', 'drop');

      expect(await failureOf(transport().send(sender(), message))).toMatchObject({
        phase: 'login',
        code: 'ECONNECTION',
      });
    });

    it.each([
      ['MAIL', '451 4.3.0 Try again later', 451],
      ['MAIL', '550 5.7.1 Sender rejected', 550],
      ['RCPT', '450 4.2.1 Mailbox busy', 450],
      ['RCPT', '550 5.1.1 No such user', 550],
      ['DATA', '452 4.3.1 Insufficient storage', 452],
      ['DATA', '554 5.5.1 No valid recipients', 554],
    ] as const)('envelope: %s is answered with "%s"', async (stage, reply, code) => {
      server().at(stage, reply);

      const failure = await failureOf(transport().send(sender(), message));

      expect(failure).toMatchObject({ phase: 'envelope', responseCode: code, response: reply });
      expect(server().bodiesReceived()).toBe(0);
    });

    it.each(['MAIL', 'RCPT', 'DATA'] as const)(
      'envelope: the connection drops at %s, before any of the message is sent',
      async (stage) => {
        server().at(stage, 'drop');

        const failure = await failureOf(transport().send(sender(), message));

        expect(failure).toMatchObject({ phase: 'envelope', code: 'ECONNECTION' });
        expect(failure.responseCode).toBeUndefined();
        expect(server().bodiesReceived()).toBe(0);
      },
    );

    it('envelope: the server goes silent at RCPT', async () => {
      server().at('RCPT', 'silent');

      expect(await failureOf(transport().send(sender(), message))).toMatchObject({
        phase: 'envelope',
        code: 'ETIMEDOUT',
      });
    });

    it.each([
      ['451 4.3.0 Temporary failure, try again', 451],
      ['554 5.7.1 Message rejected as spam', 554],
    ])('body: the server answers the message itself with "%s"', async (reply, code) => {
      server().at('BODY', reply);

      const failure = await failureOf(transport().send(sender(), message));

      expect(failure).toMatchObject({ phase: 'body', responseCode: code, response: reply });
      expect(server().accepted).toHaveLength(0);
    });

    it('body: the connection drops after the message was received and before the reply', async () => {
      server().at('BODY', 'drop');

      const failure = await failureOf(transport().send(sender(), message));

      expect(failure).toMatchObject({ phase: 'body', code: 'ECONNECTION' });
      expect(failure.responseCode).toBeUndefined();
      // The server had the whole message. Whether it kept it is unknowable from here.
      expect(server().bodiesReceived()).toBe(1);
    });

    it('body: the server goes silent after the message was received', async () => {
      server().at('BODY', 'silent');

      const failure = await failureOf(transport().send(sender(), message));

      expect(failure).toMatchObject({ phase: 'body', code: 'ETIMEDOUT' });
      expect(server().bodiesReceived()).toBe(1);
    });
  });

  describe('never sends the message twice', () => {
    it.each(['MAIL', 'RCPT', 'DATA', 'BODY'] as const)(
      'when the connection drops at %s: one connection, one attempt',
      async (stage) => {
        server().at(stage, 'drop');

        await failureOf(transport().send(sender(), message));
        // Longer than any delay after which a retrying client would try again.
        await new Promise((resolve) => setTimeout(resolve, 300));

        expect(server().sessions).toHaveLength(1);
        expect(server().bodiesReceived()).toBe(stage === 'BODY' ? 1 : 0);
      },
    );
  });

  describe('time limits and cleanup', () => {
    it('gives up on a conversation that exceeds the total time limit', async () => {
      server().at('BODY', 'silent');
      const smtp = transport({ timeouts: { ...FAST, socketMs: 5000, totalMs: 250 } });
      const startedAt = Date.now();

      const failure = await failureOf(smtp.send(sender(), message));

      expect(failure).toMatchObject({ phase: 'body', code: 'ETIMEDOUT' });
      expect(failure.message).toMatch(/longer than 250 ms/);
      expect(Date.now() - startedAt).toBeLessThan(2000);
    });

    it('closes its connection straight after a refusal, without waiting for a timeout', async () => {
      // The silence limit is far longer than this test waits, so a connection
      // found closed was closed by the transport, not by a timer.
      const smtp = transport({ timeouts: { ...FAST, socketMs: 30_000 } });

      for (const stage of ['AUTH', 'MAIL', 'RCPT', 'DATA', 'BODY'] as const) {
        server().at(stage, '451 4.0.0 Not now', { times: 1 });
        await failureOf(smtp.send(sender(), message));
      }

      await closed();
      expect(server().sessions).toHaveLength(5);
    });

    it('works again on the next send after a failure', async () => {
      const smtp = transport();
      server().at('BODY', 'drop', { times: 1 });
      await failureOf(smtp.send(sender(), message));

      await smtp.send(sender(), message);

      expect(server().accepted).toHaveLength(1);
    });

    it('closing the transport ends a send that is still in progress', async () => {
      server().at('BODY', 'silent');
      const smtp = transport({ timeouts: { ...FAST, socketMs: 5000 } });
      const sending = failureOf(smtp.send(sender(), message));
      while (server().bodiesReceived() === 0) {
        await new Promise((resolve) => setTimeout(resolve, 5));
      }

      await smtp.close();

      expect(await sending).toMatchObject({ phase: 'body' });
      await closed();
    });
  });

  /**
   * The reason this transport exists instead of a call to Nodemailer's
   * `createTransport()`. If a later Nodemailer version starts saying where a
   * connection failed, this test fails, and the transport could be simplified.
   */
  describe("why not Nodemailer's own transport", () => {
    const viaNodemailer = async (pool: boolean) => {
      const transporter = createTransport({
        host: server().host,
        port: server().port,
        secure: false,
        auth: TEST_SMTP_CREDENTIALS,
        socketTimeout: 500,
        ...(pool ? { pool: true, maxRequeues: 0 } : {}),
      });
      try {
        await transporter.sendMail({
          from: 'a@example.com',
          to: 'b@example.com',
          subject: 'Subject',
          text: 'Body',
        });
        throw new Error('Expected the send to fail.');
      } catch (error) {
        const { code, command, responseCode } = error as Record<string, unknown>;
        return { code, command, responseCode };
      } finally {
        transporter.close();
      }
    };

    it.each([
      ['plain', false],
      ['pooled', true],
    ])(
      'its %s transport reports a drop before the message and a drop after it identically',
      async (_name, pool) => {
        server().at('MAIL', 'drop');
        const beforeMessage = await viaNodemailer(pool);
        const bodiesBefore = server().bodiesReceived();

        server().reset();
        server().at('BODY', 'drop');
        const afterMessage = await viaNodemailer(pool);

        // One was certainly not sent; the other may have been delivered.
        expect(bodiesBefore).toBe(0);
        expect(server().bodiesReceived()).toBe(1);
        // And nothing in the error tells them apart.
        expect(beforeMessage).toEqual({ code: 'ECONNECTION', command: 'CONN' });
        expect(afterMessage).toEqual(beforeMessage);
      },
    );

    it('whereas this transport tells them apart', async () => {
      server().at('MAIL', 'drop');
      const beforeMessage = await failureOf(transport().send(sender(), message));

      server().reset();
      server().at('BODY', 'drop');
      const afterMessage = await failureOf(transport().send(sender(), message));

      expect(beforeMessage.phase).toBe('envelope');
      expect(afterMessage.phase).toBe('body');
    });
  });
});
