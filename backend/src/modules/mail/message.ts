import { createTransport } from 'nodemailer';
import type { OutgoingMessage } from './transport.js';

/**
 * The Message-ID of an email: `<{emailId}@{sender's domain}>`.
 *
 * It is a pure function of the email, not generated per attempt. If the same
 * email were ever handed to a mail server twice (which the application works
 * hard to prevent, and an operator resending by hand might do), both copies
 * carry the same Message-ID, and a receiving system that de-duplicates on it
 * can drop the second.
 */
export function messageIdFor(emailId: string, senderAddress: string): string {
  const domain = senderAddress.slice(senderAddress.lastIndexOf('@') + 1) || 'localhost';
  return `<${emailId}@${domain}>`;
}

export function buildMessage(email: {
  id: string;
  recipient: string;
  campaign: { subject: string; bodyHtml: string; bodyText: string };
  sender: { email: string; displayName: string };
}): OutgoingMessage {
  return {
    from: { name: email.sender.displayName, address: email.sender.email },
    to: email.recipient,
    subject: email.campaign.subject,
    // Sanitized when the campaign was stored; sent as stored.
    html: email.campaign.bodyHtml,
    text: email.campaign.bodyText,
    messageId: messageIdFor(email.id, email.sender.email),
  };
}

/** A message as it goes on the wire, with the addresses SMTP is told separately. */
export interface ComposedMessage {
  /** The complete RFC 5322 message: headers, a text part, and an HTML part. */
  raw: Buffer;
  /** The Message-ID header, as the message carries it. */
  messageId: string;
  /** MAIL FROM and RCPT TO: bare addresses, no display names. */
  envelope: { from: string; to: string[] };
}

// Nodemailer's stream transport builds a message and transmits nothing. It is
// used here only as the message builder, so that header encoding, MIME
// structure, and line folding are Nodemailer's, not ours.
const composer = createTransport({ streamTransport: true, buffer: true, newline: 'unix' });

/**
 * Turns a message into the bytes that are sent. Every transport sends exactly
 * what this returns, so what the tests and load runs build with the stream
 * transport is what Ethereal receives from the SMTP transport.
 */
export async function composeMessage(message: OutgoingMessage): Promise<ComposedMessage> {
  const info = await composer.sendMail({
    from: message.from,
    to: message.to,
    subject: message.subject,
    html: message.html,
    text: message.text,
    messageId: message.messageId,
  });

  return {
    // With `buffer: true` the built message is a Buffer.
    raw: info.message as Buffer,
    messageId: info.messageId,
    envelope: { from: info.envelope.from || message.from.address, to: info.envelope.to },
  };
}
