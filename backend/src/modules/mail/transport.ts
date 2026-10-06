/**
 * The boundary between the worker and whatever actually delivers mail.
 *
 * The worker knows nothing about SMTP. It hands a message to a transport and
 * gets back either a result or a `MailSendError` that says, in one of three
 * words, what the worker may do next. Keeping that decision vocabulary here
 * means the retry and no-resend rules live in one place and are tested
 * without a mail server.
 */

/** The mailbox a message is sent from, as stored for a sender. */
export interface MailSender {
  id: string;
  email: string;
  displayName: string;
  smtpHost: string;
  smtpPort: number;
  smtpSecure: boolean;
  smtpUser: string;
  /** AES-256-GCM ciphertext. A transport that needs the password decrypts it. */
  smtpPassEncrypted: string;
}

export interface OutgoingMessage {
  from: { name: string; address: string };
  to: string;
  subject: string;
  html: string;
  text: string;
  /**
   * Chosen by us, derived from the email's ID, and therefore the same on every
   * attempt for that email. See docs/QUEUE_DESIGN.md, section 8.
   */
  messageId: string;
}

export interface SendResult {
  /** The Message-ID the message was sent under. */
  messageId: string;
  /** The server's final reply, for the record. */
  response: string;
  /** Where the message can be viewed, when the provider offers that (Ethereal does). */
  previewUrl: string | null;
}

/**
 * What a failed send means for the email.
 *
 *   transient   The server did not take the message (could not connect, or
 *               replied 4xx). Trying again later is safe.
 *   permanent   The server refused the message (5xx). Trying again is pointless.
 *   ambiguous   The connection broke after the message was transmitted and
 *               before the server's reply arrived. It may or may not have been
 *               accepted. Trying again could deliver it twice, so we do not.
 */
export type MailFailureKind = 'transient' | 'permanent' | 'ambiguous';

export class MailSendError extends Error {
  constructor(
    readonly kind: MailFailureKind,
    /** Short and safe to store and show: an SMTP reply or an error code. Never a credential. */
    message: string,
    options: { cause?: unknown } = {},
  ) {
    super(message, options.cause === undefined ? undefined : { cause: options.cause });
    this.name = 'MailSendError';
  }
}

export interface MailTransport {
  /** @throws MailSendError for any failure whose meaning the transport can tell. */
  send(sender: MailSender, message: OutgoingMessage): Promise<SendResult>;
  /** Releases connections. Called once, at shutdown. */
  close(): Promise<void>;
}
