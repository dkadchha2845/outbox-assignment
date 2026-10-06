/** How far the SMTP conversation had got when it failed. */
export type SmtpPhase =
  /** Opening the connection, the greeting, EHLO, and the TLS upgrade. */
  | 'connect'
  /** Authenticating. Nothing about the message has been said yet. */
  | 'login'
  /** MAIL FROM, RCPT TO, and the DATA command, up to the server's go-ahead. */
  | 'envelope'
  /** The message itself was handed to the socket. From here on the server may have it. */
  | 'body';

/**
 * A failed SMTP conversation, with what is needed to decide what it means:
 * where it failed and what, if anything, the server said.
 */
export class SmtpFailure extends Error {
  readonly phase: SmtpPhase;
  /** Nodemailer's code: ECONNECTION, ETIMEDOUT, EAUTH, EENVELOPE, and so on. */
  readonly code: string | undefined;
  /** The server's reply code, if the failure was a reply. */
  readonly responseCode: number | undefined;
  /** The server's reply text, if any. Never contains what we sent. */
  readonly response: string | undefined;

  constructor(phase: SmtpPhase, cause: unknown) {
    const details = (cause ?? {}) as { code?: unknown; responseCode?: unknown; response?: unknown };
    super(cause instanceof Error ? cause.message : 'SMTP conversation failed', { cause });
    this.name = 'SmtpFailure';
    this.phase = phase;
    this.code = typeof details.code === 'string' ? details.code : undefined;
    this.responseCode = typeof details.responseCode === 'number' ? details.responseCode : undefined;
    this.response = typeof details.response === 'string' ? details.response : undefined;
  }
}
