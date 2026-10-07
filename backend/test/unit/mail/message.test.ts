import { describe, expect, it } from 'vitest';
import { buildMessage, messageIdFor } from '../../../src/modules/mail/message.js';
import { createStreamTransport } from '../../../src/modules/mail/stream.transport.js';
import type { MailSender } from '../../../src/modules/mail/transport.js';

const EMAIL_ID = '0192a1b2-c3d4-7e5f-8a6b-0c1d2e3f4a5b';
const email = {
  id: EMAIL_ID,
  recipient: 'john.smith@example.com',
  campaign: {
    subject: 'Meeting follow-up',
    bodyHtml: '<p>Hi <strong>John</strong>, just following up.</p>',
    bodyText: 'Hi John, just following up.',
  },
  sender: { email: 'oliver.brown@ethereal.email', displayName: 'Oliver Brown' },
};
const sender = { id: 's-1', ...email.sender } as MailSender;

describe('messageIdFor', () => {
  it('uses "localhost" for an address with no domain, so that the ID is still well formed', () => {
    expect(messageIdFor(EMAIL_ID, 'postmaster@')).toBe(`<${EMAIL_ID}@localhost>`);
    expect(messageIdFor(EMAIL_ID, '')).toBe(`<${EMAIL_ID}@localhost>`);
  });

  it('takes what follows the last @, as a quoted local part may contain one', () => {
    expect(messageIdFor(EMAIL_ID, '"odd@local"@example.com')).toBe(`<${EMAIL_ID}@example.com>`);
  });

  it("is the email's ID at the sender's domain", () => {
    expect(messageIdFor(EMAIL_ID, 'oliver.brown@ethereal.email')).toBe(
      `<${EMAIL_ID}@ethereal.email>`,
    );
  });

  it('is the same every time for the same email, so a resend can be recognized', () => {
    const ids = Array.from({ length: 5 }, () => messageIdFor(EMAIL_ID, 'a@example.com'));

    expect(new Set(ids).size).toBe(1);
  });

  it('differs between emails', () => {
    expect(messageIdFor('a', 'x@example.com')).not.toBe(messageIdFor('b', 'x@example.com'));
  });
});

describe('buildMessage', () => {
  it('takes every part of the message from the stored email', () => {
    expect(buildMessage(email)).toEqual({
      from: { name: 'Oliver Brown', address: 'oliver.brown@ethereal.email' },
      to: 'john.smith@example.com',
      subject: 'Meeting follow-up',
      html: '<p>Hi <strong>John</strong>, just following up.</p>',
      text: 'Hi John, just following up.',
      messageId: `<${EMAIL_ID}@ethereal.email>`,
    });
  });
});

describe('stream transport', () => {
  const send = async () => {
    const built: string[] = [];
    const transport = createStreamTransport({ onMessage: (raw) => built.push(raw) });
    const result = await transport.send(sender, buildMessage(email));
    return { result, raw: built[0] ?? '' };
  };

  it('builds a real message with our Message-ID and both a text and an HTML part', async () => {
    const { result, raw } = await send();

    expect(result.messageId).toBe(`<${EMAIL_ID}@ethereal.email>`);
    expect(raw).toContain(`Message-ID: <${EMAIL_ID}@ethereal.email>`);
    expect(raw).toContain('From: Oliver Brown <oliver.brown@ethereal.email>');
    expect(raw).toContain('To: john.smith@example.com');
    expect(raw).toContain('Subject: Meeting follow-up');
    expect(raw).toMatch(/Content-Type: multipart\/alternative/);
    expect(raw).toMatch(/Content-Type: text\/plain/);
    expect(raw).toMatch(/Content-Type: text\/html/);
    expect(raw).toContain('Hi John, just following up.');
  });

  it('says plainly in its result that nothing was transmitted', async () => {
    const { result } = await send();

    expect(result).toMatchObject({ previewUrl: null });
    expect(result.response).toMatch(/not transmitted/);
  });

  it('does not let a subject smuggle in another header', async () => {
    const built: string[] = [];
    const transport = createStreamTransport({ onMessage: (raw) => built.push(raw) });

    await transport.send(
      sender,
      buildMessage({
        ...email,
        campaign: { ...email.campaign, subject: 'Hello\r\nBcc: victim@example.com' },
      }),
    );

    // The API rejects such a subject; this shows the mail library would not obey it either.
    expect(built[0]).not.toMatch(/^Bcc:/m);
  });
});
