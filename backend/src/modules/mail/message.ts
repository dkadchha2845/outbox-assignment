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
