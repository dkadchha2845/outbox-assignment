import { describe, expect, it } from 'vitest';
import { SmtpFailure } from '../../../src/modules/mail/smtp-failure.js';

describe('SmtpFailure', () => {
  it('keeps the phase, and what Nodemailer said: its code, the server’s reply code and text', () => {
    const cause = Object.assign(new Error('Mailbox unavailable'), {
      code: 'EENVELOPE',
      responseCode: 550,
      response: '550 5.1.1 No such user',
    });
    const failure = new SmtpFailure('envelope', cause);

    expect(failure).toMatchObject({
      name: 'SmtpFailure',
      phase: 'envelope',
      message: 'Mailbox unavailable',
      code: 'EENVELOPE',
      responseCode: 550,
      response: '550 5.1.1 No such user',
    });
    expect(failure.cause).toBe(cause);
  });

  it('has no reply for a failure that was not one: a connection that dropped', () => {
    const failure = new SmtpFailure(
      'body',
      Object.assign(new Error('read ECONNRESET'), { code: 'ECONNRESET' }),
    );

    expect(failure.code).toBe('ECONNRESET');
    expect(failure.responseCode).toBeUndefined();
    expect(failure.response).toBeUndefined();
  });

  it.each([
    ['undefined', undefined],
    ['null', null],
    ['a string', 'socket hang up'],
    ['an empty object', {}],
  ])(
    'survives a cause that is %s, with a general message and nothing invented',
    (_label, cause) => {
      const failure = new SmtpFailure('connect', cause);

      expect(failure.message).toBe('SMTP conversation failed');
      expect(failure.phase).toBe('connect');
      expect(failure.code).toBeUndefined();
      expect(failure.responseCode).toBeUndefined();
      expect(failure.response).toBeUndefined();
    },
  );

  it('ignores fields of the wrong type, which a classifier would otherwise misread', () => {
    const failure = new SmtpFailure('login', { code: 535, responseCode: '535', response: 535 });

    expect(failure.code).toBeUndefined();
    expect(failure.responseCode).toBeUndefined();
    expect(failure.response).toBeUndefined();
  });
});
