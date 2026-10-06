import { describe, expect, it } from 'vitest';
import {
  classifySmtpFailure,
  toMailSendError,
  type SmtpFailureFacts,
} from '../../../src/modules/mail/classify-error.js';
import { SmtpFailure, type SmtpPhase } from '../../../src/modules/mail/smtp-failure.js';
import { MailSendError } from '../../../src/modules/mail/transport.js';

/**
 * The decision table of docs/QUEUE_DESIGN.md, section 5, case by case. The
 * failures are shaped as Nodemailer produces them: a `code`, and for a reply
 * from the server a `responseCode` and the `response` text. That the transport
 * really produces these shapes, phase included, is shown against a live SMTP
 * conversation in smtp-transport.test.ts and smtp-failures.test.ts.
 */

type Case = [name: string, facts: SmtpFailureFacts];

const reply = (phase: SmtpPhase, code: string, response: string): SmtpFailureFacts => ({
  phase,
  code,
  responseCode: Number(response.slice(0, 3)),
  response,
});

describe('classifySmtpFailure', () => {
  describe('transient: the server did not take the message, so trying again is safe', () => {
    const cases: Case[] = [
      ['connection refused', { phase: 'connect', code: 'ESOCKET' }],
      ['the server name does not resolve', { phase: 'connect', code: 'EDNS' }],
      ['connecting timed out', { phase: 'connect', code: 'ETIMEDOUT' }],
      ['the greeting never arrived', { phase: 'connect', code: 'ETIMEDOUT' }],
      [
        'the server closed the connection before greeting',
        { phase: 'connect', code: 'ECONNECTION' },
      ],
      ['the TLS upgrade failed', { phase: 'connect', code: 'ETLS' }],
      ['the server sent something that is not SMTP', { phase: 'connect', code: 'EPROTOCOL' }],
      ['421 at the greeting', reply('connect', 'EPROTOCOL', '421 4.3.2 Service not available')],
      ['the connection dropped during login', { phase: 'login', code: 'ECONNECTION' }],
      ['login timed out', { phase: 'login', code: 'ETIMEDOUT' }],
      ['454 at login', reply('login', 'EAUTH', '454 4.7.0 Temporary authentication failure')],
      ['the connection dropped at MAIL FROM', { phase: 'envelope', code: 'ECONNECTION' }],
      ['the connection dropped at RCPT TO', { phase: 'envelope', code: 'ECONNECTION' }],
      ['the connection dropped at the DATA command', { phase: 'envelope', code: 'ECONNECTION' }],
      ['silence at RCPT TO', { phase: 'envelope', code: 'ETIMEDOUT' }],
      ['451 at MAIL FROM', reply('envelope', 'EENVELOPE', '451 4.3.0 Try again later')],
      ['450 at RCPT TO (greylisting)', reply('envelope', 'EENVELOPE', '450 4.2.1 Mailbox busy')],
      ['452 at the DATA command', reply('envelope', 'EENVELOPE', '452 4.3.1 Insufficient storage')],
      ['451 after the message', reply('body', 'EMESSAGE', '451 4.3.0 Temporary failure')],
      ['421 after the message', reply('body', 'EMESSAGE', '421 4.3.2 Shutting down')],
      ['a failure with no code at all, before the message', { phase: 'connect' }],
    ];

    it.each(cases)('%s', (_name, facts) => {
      expect(classifySmtpFailure(facts).kind).toBe('transient');
    });
  });

  describe('permanent: the server refused, or our input is unusable; trying again is pointless', () => {
    const cases: Case[] = [
      ['554 at the greeting', reply('connect', 'EPROTOCOL', '554 5.3.2 No SMTP service here')],
      [
        '535 wrong password',
        reply('login', 'EAUTH', '535 5.7.8 Authentication credentials invalid'),
      ],
      ['534 authentication mechanism too weak', reply('login', 'EAUTH', '534 5.7.9 Too weak')],
      ['550 at MAIL FROM', reply('envelope', 'EENVELOPE', '550 5.7.1 Sender rejected')],
      ['550 at RCPT TO (no such user)', reply('envelope', 'EENVELOPE', '550 5.1.1 No such user')],
      ['554 at the DATA command', reply('envelope', 'EENVELOPE', '554 5.5.1 No valid recipients')],
      ['554 after the message (rejected as spam)', reply('body', 'EMESSAGE', '554 5.7.1 Spam')],
      ['552 after the message (too large)', reply('body', 'EMESSAGE', '552 5.3.4 Too large')],
      ['no credentials could be offered', { phase: 'login', code: 'EAUTH' }],
      ['an address the client itself rejects', { phase: 'envelope', code: 'EENVELOPE' }],
      ['an empty message', { phase: 'envelope', code: 'EMESSAGE' }],
    ];

    it.each(cases)('%s', (_name, facts) => {
      expect(classifySmtpFailure(facts).kind).toBe('permanent');
    });
  });

  describe('ambiguous: the message was transmitted and the outcome is unknown; never resent', () => {
    const cases: Case[] = [
      ['the connection dropped after the message', { phase: 'body', code: 'ECONNECTION' }],
      ['silence after the message', { phase: 'body', code: 'ETIMEDOUT' }],
      ['the socket failed after the message', { phase: 'body', code: 'ESOCKET' }],
      [
        'the whole conversation ran out of time after the message',
        { phase: 'body', code: 'ETIMEDOUT' },
      ],
      ['the reply after the message was not SMTP', { phase: 'body', code: 'EPROTOCOL' }],
      ['the message stream failed part-way', { phase: 'body', code: 'ESTREAM' }],
      ['a failure with no code at all, after the message', { phase: 'body' }],
      [
        'a reply after the message that is neither 4xx nor 5xx',
        { phase: 'body', code: 'EPROTOCOL', responseCode: 250, response: '250 but also not' },
      ],
      [
        'an input problem reported only after the message left',
        { phase: 'body', code: 'EENVELOPE' },
      ],
    ];

    it.each(cases)('%s', (_name, facts) => {
      expect(classifySmtpFailure(facts).kind).toBe('ambiguous');
    });
  });

  describe('the rule behind the table', () => {
    const phases: SmtpPhase[] = ['connect', 'login', 'envelope', 'body'];
    const codes = [undefined, 'ECONNECTION', 'ETIMEDOUT', 'ESOCKET', 'EDNS', 'ETLS', 'EPROTOCOL'];

    it("the server's reply decides, wherever it came: every 4xx is transient, every 5xx permanent", () => {
      for (const phase of phases) {
        for (let responseCode = 400; responseCode <= 599; responseCode += 1) {
          const { kind } = classifySmtpFailure({ phase, code: 'EMESSAGE', responseCode });
          expect(kind, `${responseCode} during ${phase}`).toBe(
            responseCode < 500 ? 'transient' : 'permanent',
          );
        }
      }
    });

    it('with no reply, nothing after the message started is ever retried', () => {
      for (const code of [...codes, 'EAUTH', 'EENVELOPE', 'EMESSAGE', 'SOMETHING_NEW']) {
        expect(classifySmtpFailure({ phase: 'body', code }).kind, String(code)).toBe('ambiguous');
      }
    });

    it('with no reply, a connection problem before the message is always retried', () => {
      for (const phase of ['connect', 'login', 'envelope'] as const) {
        for (const code of [...codes, 'SOMETHING_NEW']) {
          expect(classifySmtpFailure({ phase, code }).kind, `${code} during ${phase}`).toBe(
            'transient',
          );
        }
      }
    });

    it('is never ambiguous for a failure before the message started', () => {
      for (const phase of ['connect', 'login', 'envelope'] as const) {
        for (const code of [...codes, 'EAUTH', 'EENVELOPE', 'EMESSAGE', 'ECONFIG']) {
          expect(classifySmtpFailure({ phase, code }).kind).not.toBe('ambiguous');
        }
      }
    });
  });

  describe('the reason', () => {
    it("is the server's own reply when there is one", () => {
      expect(classifySmtpFailure(reply('envelope', 'EENVELOPE', '550 5.1.1 No such user'))).toEqual(
        {
          kind: 'permanent',
          reason: '550 5.1.1 No such user',
        },
      );
    });

    it('puts a multi-line reply on one line and strips control characters', () => {
      const { reason } = classifySmtpFailure(
        reply('body', 'EMESSAGE', '554-5.7.1 Rejected\r\n554 5.7.1 by policy\u0007\u001b[31m'),
      );

      expect(reason).toBe('554-5.7.1 Rejected 554 5.7.1 by policy [31m');
    });

    it('bounds the length of a reply', () => {
      const { reason } = classifySmtpFailure(
        reply('envelope', 'EENVELOPE', `550 ${'x'.repeat(2000)}`),
      );

      expect(reason).toHaveLength(300);
      expect(reason.endsWith('…')).toBe(true);
    });

    it('falls back to the code when a reply has no text', () => {
      expect(classifySmtpFailure({ phase: 'envelope', responseCode: 550 }).reason).toBe('550');
    });

    it.each([
      ['connect', 'ETIMEDOUT', 'Could not connect to the mail server (ETIMEDOUT).'],
      [
        'login',
        'ECONNECTION',
        'The connection to the mail server was lost while logging in (ECONNECTION).',
      ],
      [
        'envelope',
        'ECONNECTION',
        'The connection to the mail server was lost before the message was sent (ECONNECTION).',
      ],
    ] as const)('says where a connection problem happened: %s', (phase, code, expected) => {
      expect(classifySmtpFailure({ phase, code }).reason).toBe(expected);
    });

    it('says plainly that an ambiguous outcome was not retried, and why', () => {
      expect(classifySmtpFailure({ phase: 'body', code: 'ECONNECTION' }).reason).toBe(
        'The connection was lost after the message was transmitted and before the mail server ' +
          'confirmed it (ECONNECTION). It may or may not have been delivered, so it was not sent again.',
      );
    });

    it('names unusable credentials without showing them', () => {
      expect(classifySmtpFailure({ phase: 'login', code: 'EAUTH' }).reason).toBe(
        'The mailbox credentials could not be used to log in (EAUTH).',
      );
    });
  });
});

describe('toMailSendError', () => {
  it('classifies an SMTP failure and keeps it as the cause', () => {
    const failure = new SmtpFailure(
      'envelope',
      Object.assign(new Error('Recipient command failed: 550 5.1.1 No such user'), {
        code: 'EENVELOPE',
        responseCode: 550,
        response: '550 5.1.1 No such user',
        command: 'RCPT TO',
      }),
    );

    const error = toMailSendError(failure);

    expect(error).toBeInstanceOf(MailSendError);
    expect(error).toMatchObject({ kind: 'permanent', message: '550 5.1.1 No such user' });
    expect(error.cause).toBe(failure);
  });

  it('passes an error that is already classified through unchanged', () => {
    const already = new MailSendError('permanent', 'The password could not be read.');

    expect(toMailSendError(already)).toBe(already);
  });

  it.each([
    ['a plain Error', new Error('socket hang up')],
    ['a TypeError from a bug', new TypeError("Cannot read properties of undefined (reading 'x')")],
    ['a string', 'boom'],
    ['undefined', undefined],
    ['a Nodemailer-shaped error that did not come from the transport', { code: 'ECONNECTION' }],
  ])('treats %s as "may have been sent"', (_name, thrown) => {
    const error = toMailSendError(thrown);

    expect(error).toMatchObject({
      kind: 'ambiguous',
      message: 'The mail transport failed unexpectedly.',
    });
    expect(error.cause).toBe(thrown);
  });

  it("does not put a library's error text into the reason", () => {
    const failure = new SmtpFailure(
      'connect',
      Object.assign(new Error('connect ECONNREFUSED 10.1.2.3:587 at /srv/app/internal/path.js'), {
        code: 'ESOCKET',
      }),
    );

    expect(toMailSendError(failure).message).toBe(
      'Could not connect to the mail server (ESOCKET).',
    );
  });
});
